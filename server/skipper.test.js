const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createSkipper } = require("./skipper.js");

const item = (id, name, artists, extra = {}) => ({
  type: "track",
  uri: `spotify:track:${id}`,
  name,
  album: { name: "Single" },
  artists: artists.map(([aid, an]) => ({ id: aid, name: an })),
  ...extra,
});

function setup({
  countries = {},
  blocked = [],
  dryRun = false,
  currents,
  now,
  log,
  devices,
  home,
}) {
  const calls = { next: 0, pause: 0, skipped: [], alerts: [], sleeps: [] };
  let n = 0;
  const spotify = {
    current: async () => currents[Math.min(n++, currents.length - 1)],
    queue: async () => [],
    next: async () => (calls.nextImpl ? calls.nextImpl() : calls.next++),
    pause: async () => (calls.pauseImpl ? calls.pauseImpl() : calls.pause++),
    ...(devices
      ? {
          devices: async () => {
            calls.devices = (calls.devices || 0) + 1;
            return devices;
          },
        }
      : {}),
  };
  const lookup = { countriesOf: (id) => countries[id], lookup: async () => {} };
  const lists = {
    sets: () => ({ blocked: new Set(blocked), allowed: new Set() }),
  };
  const notify = {
    skipped: (x) => calls.skipped.push(x),
    alert: (kind, text) => calls.alerts.push({ kind, text }),
  };
  const skipper = createSkipper({
    spotify,
    lookup,
    lists,
    notify,
    home,
    dryRun,
    deadlineMs: 20,
    now,
    log,
    sleep: async (ms) => {
      calls.sleeps.push(ms);
    },
  });
  return { skipper, calls };
}

const playing = (it) => ({ playing: true, item: it });

test("skips a Russian artist and reports it", async () => {
  const it = item("t1", "ELLA", [["ru1", "SUPERFRESH"]]);
  const { skipper, calls } = setup({
    countries: { ru1: ["RU"] },
    currents: [playing(it)],
  });
  assert.equal(await skipper.tick(), 500, "checks again soon after a skip");
  assert.equal(calls.next, 1);
  assert.equal(calls.skipped[0].result.reason, "Russian artist");
  assert.deepEqual(calls.skipped[0].artist, { id: "ru1", name: "SUPERFRESH" });
  assert.equal(skipper.stats().skips, 1);
});

test("keeps an artist with a Ukrainian country", async () => {
  const it = item("t2", "Hit", [["mix", "Dual"]]);
  const { skipper, calls } = setup({
    countries: { mix: ["RU", "UA"] },
    currents: [playing(it)],
  });
  await skipper.tick();
  assert.equal(calls.next, 0);
});

test("with the desktop app open, doesn't skip when the track changed before the skip", async () => {
  const a = item("t3", "Hit", [["ru1", "Star"]]);
  const b = item("t4", "Other", [["x", "Someone"]]);
  const { skipper, calls } = setup({
    countries: { ru1: ["RU"] },
    currents: [playing(a), playing(b)],
    devices: [{ type: "Computer" }],
  });
  await skipper.tick();
  assert.equal(calls.next, 0);
});

test("pauses after 15 skips in a row", async () => {
  const currents = [];
  for (let i = 0; i < 16; i++) {
    const it = item(`r${i}`, "Song", [["ru1", "Star"]]);
    currents.push(playing(it));
  }
  const { skipper, calls } = setup({ countries: { ru1: ["RU"] }, currents });
  for (let i = 0; i < 16; i++) await skipper.tick();
  assert.equal(calls.next, 15);
  assert.equal(calls.pause, 1);
  assert.equal(calls.alerts[0].kind, "loop");
});

test("dry run reports without skipping", async () => {
  const it = item("t5", "Song", [["b1", "Blocked"]]);
  const { skipper, calls } = setup({
    blocked: ["b1"],
    dryRun: true,
    currents: [playing(it)],
  });
  await skipper.tick();
  assert.equal(calls.next, 0);
  assert.equal(calls.skipped[0].dryRun, true);
});

test("paused filter and episodes are left alone; idle and paused polling slow down", async () => {
  const ru = item("t6", "Song", [["b1", "Blocked"]]);
  const p = setup({ blocked: ["b1"], currents: [playing(ru)] });
  p.skipper.setPaused(true);
  await p.skipper.tick();
  assert.equal(p.calls.next, 0);
  const ep = setup({
    blocked: ["b1"],
    currents: [playing({ type: "episode", uri: "spotify:episode:e" })],
  });
  await ep.skipper.tick();
  assert.equal(ep.calls.next, 0);
  assert.equal(await setup({ currents: [null] }).skipper.tick(), 30000);
  assert.equal(
    await setup({ currents: [{ playing: false, item: ru }] }).skipper.tick(),
    5000,
  );
});

test("a pause is checked every 5 s for 10 minutes, then every 30 s", async () => {
  let t = 0;
  const it = item("pp", "Song", [["x", "Someone"]]);
  const { skipper } = setup({
    currents: [{ playing: false, item: it }],
    now: () => t,
  });
  assert.equal(await skipper.tick(), 5000);
  t = 599000;
  assert.equal(await skipper.tick(), 5000);
  t = 600001;
  assert.equal(await skipper.tick(), 30000);
});

test("after a skip, checks every 0.3 s while Spotify still shows the skipped track", async () => {
  let t = 0;
  const it = item("ss", "Song", [["ru1", "Star"]], { duration_ms: 200000 });
  const cur = { playing: true, item: it, progressMs: 100 };
  const { skipper, calls } = setup({
    countries: { ru1: ["RU"] },
    currents: [cur],
    now: () => t,
  });
  assert.equal(await skipper.tick(), 500);
  assert.equal(calls.next, 1);
  t = 500;
  assert.equal(await skipper.tick(), 300);
  t = 1900;
  assert.equal(await skipper.tick(), 300);
  t = 2100;
  assert.equal(await skipper.tick(), 3000, "gives up after 2 s");
  assert.equal(calls.next, 1);
});

test("recheck re-decides the current track (e.g. after /block)", async () => {
  const it = item("t7", "Song", [["b1", "Band"]]);
  const blocked = [];
  const { skipper, calls } = setup({ blocked, currents: [playing(it)] });
  await skipper.tick();
  assert.equal(calls.next, 0);
  blocked.push("b1");
  skipper.recheck();
  await skipper.tick();
  assert.equal(calls.next, 1);
});

test("a failed decision is retried on the next tick", async () => {
  const it = item("t8", "Song", [["b1", "Band"]]);
  let n = 0;
  const calls = { next: 0 };
  const skipper = createSkipper({
    spotify: {
      current: async () => playing(it),
      queue: async () => [],
      next: async () => calls.next++,
      pause: async () => {},
    },
    lookup: { countriesOf: () => undefined, lookup: async () => {} },
    lists: {
      sets: () => {
        if (++n === 1) throw new Error("disk");
        return { blocked: new Set(["b1"]), allowed: new Set() };
      },
    },
    notify: { skipped() {}, alert() {} },
    deadlineMs: 20,
  });
  await assert.rejects(skipper.tick());
  await skipper.tick();
  assert.equal(calls.next, 1);
});

test("an ad keeps the fast poll so the next track is checked quickly", async () => {
  const { skipper, calls } = setup({
    currents: [{ playing: true, item: null }],
  });
  assert.equal(await skipper.tick(), 3000);
  assert.equal(calls.next, 0);
});

test("with the desktop app open, doesn't skip when playback was paused before the skip", async () => {
  const it = item("t9", "Hit", [["ru1", "Star"]]);
  const { skipper, calls } = setup({
    countries: { ru1: ["RU"] },
    currents: [playing(it), { playing: false, item: it }],
    devices: [{ type: "Computer" }],
  });
  await skipper.tick();
  assert.equal(calls.next, 0);
});

test("a kept track resets the skip streak", async () => {
  const currents = [];
  const ids = [];
  for (let i = 0; i < 31; i++) {
    const kept = i === 10;
    ids.push(kept ? "ok" : "ru1");
    const it = item(`s${i}`, "Hit", [[kept ? "ok" : "ru1", "Star"]]);
    currents.push(playing(it));
  }
  const { skipper, calls } = setup({
    countries: { ru1: ["RU"], ok: ["US"] },
    currents,
  });
  for (let i = 0; i < 31; i++) await skipper.tick();
  assert.equal(calls.next, 29);
  assert.equal(calls.pause, 1);
});

test("after the pause the streak starts fresh", async () => {
  const currents = [];
  for (let i = 0; i < 18; i++) {
    const it = item(`p${i}`, "Hit", [["ru1", "Star"]]);
    currents.push(playing(it));
  }
  const { skipper, calls } = setup({ countries: { ru1: ["RU"] }, currents });
  for (let i = 0; i < 18; i++) await skipper.tick();
  assert.equal(calls.pause, 1);
  assert.equal(calls.next, 17);
});

test("/pause and /resume start a fresh skip streak", async () => {
  const currents = [];
  for (let i = 0; i < 16; i++) {
    const it = item(`q${i}`, "Song", [["ru1", "Star"]]);
    currents.push(playing(it));
  }
  const { skipper, calls } = setup({ countries: { ru1: ["RU"] }, currents });
  for (let i = 0; i < 14; i++) await skipper.tick();
  skipper.setPaused(true);
  skipper.setPaused(false);
  for (let i = 0; i < 2; i++) await skipper.tick();
  assert.equal(calls.next, 16);
  assert.equal(calls.pause, 0);
});

test("the loop guard in dry run says it would pause", async () => {
  const currents = [];
  for (let i = 0; i < 16; i++) {
    const it = item(`d${i}`, "Song", [["ru1", "Star"]]);
    currents.push(playing(it));
  }
  const { skipper, calls } = setup({
    countries: { ru1: ["RU"] },
    currents,
    dryRun: true,
  });
  for (let i = 0; i < 16; i++) await skipper.tick();
  assert.equal(calls.pause, 0);
  assert.match(calls.alerts[0].text, /would pause/);
});

test("logs playback state changes and each decision", async () => {
  const lines = [];
  const it = item("l1", "ELLA", [["ru1", "SUPERFRESH"]]);
  const { skipper } = setup({
    countries: { ru1: ["RU"] },
    dryRun: true,
    currents: [null, null, playing(it), playing(it), playing(it)],
    log: (l) => lines.push(l),
  });
  for (let i = 0; i < 4; i++) await skipper.tick();
  assert.deepEqual(lines, [
    "[skipper] no active device",
    "[skipper] playing",
    "[skipper] ELLA — SUPERFRESH: blocked (Russian artist)",
  ]);
});

test("checks again just after the current track should end", async () => {
  let t = 0;
  const it = item("e1", "Song", [["x", "Someone"]], { duration_ms: 200000 });
  const { skipper } = setup({
    currents: [{ playing: true, item: it, progressMs: 199500 }],
    now: () => t,
  });
  assert.equal(await skipper.tick(), 800);
});

test("never polls a playing track faster than every 0.5 s", async () => {
  const it = item("e2", "Song", [["x", "Someone"]], { duration_ms: 1000 });
  const { skipper } = setup({
    currents: [{ playing: true, item: it, progressMs: 5000 }],
  });
  assert.equal(await skipper.tick(), 500);
});

test("with the desktop app open, waits until 1.5 s in before skipping", async () => {
  let t = 0;
  const it = item("g1", "Song", [["ru1", "Star"]]);
  const cur = { playing: true, item: it, progressMs: 400 };
  const { skipper, calls } = setup({
    countries: { ru1: ["RU"] },
    currents: [cur, cur],
    devices: [{ type: "Smartphone" }, { type: "Computer" }],
    now: () => t,
  });
  await skipper.tick();
  assert.ok(calls.sleeps.includes(1100), `sleeps: ${calls.sleeps}`);
  assert.equal(calls.next, 1);
});

test("without the desktop app, skips without waiting or checking again", async () => {
  const it = item("g2", "Song", [["ru1", "Star"]]);
  const cur = { playing: true, item: it, progressMs: 400 };
  const other = playing(item("g3", "Other", [["x", "Someone"]]));
  const { skipper, calls } = setup({
    countries: { ru1: ["RU"] },
    currents: [cur, other],
    devices: [{ type: "Smartphone" }],
  });
  await skipper.tick();
  assert.ok(!calls.sleeps.some((ms) => ms > 20), `sleeps: ${calls.sleeps}`);
  assert.equal(calls.next, 1);
});

test("a skip Spotify refuses is reported once and not retried", async () => {
  const ru = item("rf", "Song", [["ru1", "Star"]], { duration_ms: 200000 });
  const { skipper, calls } = setup({
    countries: { ru1: ["RU"] },
    currents: [{ playing: true, item: ru, progressMs: 1000 }],
  });
  let tries = 0;
  calls.nextImpl = () => {
    tries++;
    throw Object.assign(new Error("Spotify POST /me/player/next 403"), {
      status: 403,
    });
  };
  await skipper.tick();
  await skipper.tick();
  assert.equal(tries, 1);
  assert.deepEqual(
    calls.alerts.map((a) => a.kind),
    ["refused"],
  );
  assert.match(calls.alerts[0].text, /Song — Star/);
  assert.deepEqual(calls.skipped, []);
});

function refusedSkip(home, extra = {}) {
  const ru = item("rh", "Song", [["ru1", "Star"]], { duration_ms: 200000 });
  const lines = [];
  const s = setup({
    countries: { ru1: ["RU"] },
    currents: [{ playing: true, item: ru, progressMs: 1000 }],
    devices: [{ name: "TV Room", is_active: true, is_restricted: true }],
    home,
    log: (l) => lines.push(l),
    ...extra,
  });
  s.calls.nextImpl = () => {
    throw Object.assign(new Error("403"), {
      status: 403,
      reason: "Restriction violated",
    });
  };
  return { ...s, lines };
}

test("a skip Spotify refuses goes through the Sonos", async () => {
  const songs = [];
  const { skipper, calls, lines } = refusedSkip({
    skipSong: async (song) => songs.push(song) > 0,
  });
  assert.equal(await skipper.tick(), 500);
  assert.deepEqual(songs, [{ title: "Song", artist: "Star" }]);
  assert.equal(calls.skipped.length, 1);
  assert.deepEqual(calls.alerts, []);
  assert.ok(
    lines.some((l) =>
      /TV Room \(restricted\): Restriction violated; skipped/.test(l),
    ),
    lines.join("\n"),
  );
});

test("a refused skip is reported when the Sonos isn't playing the song", async () => {
  const { skipper, calls } = refusedSkip({ skipSong: async () => false });
  await skipper.tick();
  assert.deepEqual(calls.skipped, []);
  assert.match(calls.alerts[0].text, /TV Room.*Restriction violated/);
});

test("a refused skip is reported when home-mcp is unreachable", async () => {
  const { skipper, calls } = refusedSkip({
    skipSong: async () => {
      throw new Error("fetch failed");
    },
  });
  await skipper.tick();
  assert.deepEqual(
    calls.alerts.map((a) => a.kind),
    ["refused"],
  );
});

test("the loop guard says so when Spotify refuses to pause", async () => {
  const currents = [];
  for (let i = 0; i < 16; i++)
    currents.push(playing(item(`p${i}`, "Song", [["ru1", "Star"]])));
  const { skipper, calls } = setup({ countries: { ru1: ["RU"] }, currents });
  calls.pauseImpl = () => {
    throw Object.assign(new Error("403"), { status: 403 });
  };
  for (let i = 0; i < 16; i++) await skipper.tick();
  assert.equal(calls.next, 15);
  assert.match(calls.alerts[0].text, /wouldn't let me pause/);
});

test("the device list is only checked while something plays", async () => {
  const it = item("dv", "Song", [["x", "Someone"]]);
  const idle = setup({ currents: [null], devices: [] });
  await idle.skipper.tick();
  assert.equal(idle.calls.devices, undefined);
  const paused = setup({
    currents: [{ playing: false, item: it }],
    devices: [],
  });
  await paused.skipper.tick();
  assert.equal(paused.calls.devices, undefined);
  const play = setup({ currents: [playing(it)], devices: [] });
  await play.skipper.tick();
  assert.equal(play.calls.devices, 1);
});

test("remembers the last skipped track", async () => {
  let t = 5000;
  const ru = item("ls", "Song", [["ru1", "Star"]], { duration_ms: 200000 });
  const { skipper } = setup({
    countries: { ru1: ["RU"] },
    currents: [{ playing: true, item: ru, progressMs: 100 }],
    now: () => t,
  });
  assert.equal(skipper.lastSkip(), null);
  await skipper.tick();
  assert.deepEqual(skipper.lastSkip(), {
    title: "Song",
    artist: "Star",
    at: 5000,
  });
});
