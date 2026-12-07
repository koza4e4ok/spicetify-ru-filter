// End-to-end scenarios: runs ruFilter.js against a mocked Spicetify, Spotify API, Wikidata and MusicBrainz.
const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");

const path = require("node:path");

const SRC = fs.readFileSync(path.join(__dirname, "ruFilter.js"), "utf8");
const core = require("./ruFilter.js");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeEnv({
  genres = {},
  wikidata = {},
  mb = {},
  genresFail = false,
  batchFail = false,
  wdFail = false,
  wdHang = false,
  wdDelay = 0,
  webApiError = false,
  metaGenres = {},
  metaTracks = {},
  rowTracks = {},
  stored = {},
  gqlTracks = {},
  syncServer = { lists: {}, fail: false },
  storageFull = false,
}) {
  const rows = [];
  const menus = [];
  const observers = [];
  const calls = {
    next: 0,
    pause: 0,
    notes: [],
    cosmos: [],
    fetch: [],
    mb: [],
    gql: [],
    sync: [],
  };
  const listeners = {};
  const store = new Map(Object.entries(stored));
  class Item {
    constructor(...a) {
      this.args = a;
    }
    register() {}
    setState() {}
  }
  class SubMenu {
    constructor(...a) {
      this.args = a;
    }
    register() {
      menus.push(this);
    }
  }
  const Spicetify = {
    Player: {
      data: { item: null },
      addEventListener: (t, cb) => (listeners[t] ??= []).push(cb),
      next: () => calls.next++,
      pause: () => calls.pause++,
    },
    Queue: { nextTracks: [] },
    Menu: { Item, SubMenu },
    ContextMenu: { Item, SubMenu },
    LocalStorage: {
      get: (k) => store.get(k) ?? null,
      set: (k, v) => {
        if (storageFull) throw new Error("QuotaExceededError");
        store.set(k, v);
      },
      remove: (k) => store.delete(k),
    },
    showNotification: (m) => calls.notes.push(m),
    PopupModal: { display() {} },
    GraphQL: {
      Definitions: {},
      Request: async (def, vars) => {
        calls.gql.push(def.name);
        if (!/^[0-9a-f]{64}$/.test(def.sha256Hash || ""))
          return { errors: [{ message: "PersistedQueryNotFound" }] };
        const artists = gqlTracks[(vars.trackUri || vars.uri).split(":")[2]];
        if (!artists) return { data: { trackUnion: { __typename: "NotFound" } } };
        const items = artists.map(([id, name]) => ({
          uri: `spotify:artist:${id}`,
          profile: { name },
        }));
        if (def.name === "queryTrackArtists")
          return { data: { trackUnion: { __typename: "Track", artists: { items } } } };
        return {
          data: {
            trackUnion: {
              __typename: "Track",
              firstArtist: { items: items.slice(0, 1) },
              otherArtists: { items: items.slice(1) },
            },
          },
        };
      },
    },
    CosmosAsync: {
      get: async (url, body, headers) => {
        calls.cosmos.push(url);
        if (webApiError && url.includes("api.spotify.com"))
          return { error: { status: 429, message: "API rate limit exceeded" } };
        const meta = url.match(/metadata\/4\/(artist|track)\/([0-9a-f]{32})/);
        if (meta) {
          if (headers?.Accept !== "application/json")
            throw new SyntaxError("Unexpected token '\\n', \"\\n\\u0016\" is not valid JSON");
          const id = core.hexToBase62(meta[2]);
          if (meta[1] === "artist")
            return id in metaGenres
              ? { name: id, genre: metaGenres[id] }
              : { name: id };
          const artists = metaTracks[id];
          if (!artists) return { code: 404 };
          return {
            artist: artists.map(([aid, name]) => ({
              gid: core.base62ToHex(aid),
              name,
            })),
          };
        }
        if (genresFail) throw new Error("cosmos down");
        const batch = url.match(/\/v1\/artists\?ids=(.+)$/);
        if (batch) {
          if (batchFail) throw new Error("batch endpoint gone");
          return {
            artists: batch[1]
              .split(",")
              .map((id) => ({ id, genres: genres[id] || [] })),
          };
        }
        const one = url.match(/\/v1\/artists\/([A-Za-z0-9]+)$/);
        if (one) return { id: one[1], genres: genres[one[1]] || [] };
        throw new Error("unexpected " + url);
      },
    },
  };
  const fetch = (url, opts = {}) =>
    new Promise((resolve, reject) => {
      calls.fetch.push(url);
      const respond = (value) =>
        setTimeout(
          () => resolve(value),
          url.includes("wikidata") ? wdDelay : 0,
        );
      opts.signal?.addEventListener("abort", () =>
        reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
      );
      if (url.startsWith("https://sync.test/")) {
        const body = JSON.parse(opts.body);
        calls.sync.push({ url, headers: opts.headers, body });
        if (syncServer.fail) return respond({ ok: false, status: 503 });
        syncServer.lists = core.mergeLists(syncServer.lists, body);
        return respond({
          ok: true,
          status: 200,
          json: async () => syncServer.lists,
        });
      }
      if (url.includes("wikidata")) {
        if (wdHang) return;
        if (wdFail) return respond({ ok: false, status: 503 });
        const ids = [
          ...decodeURIComponent(url).matchAll(/"([A-Za-z0-9]+)"/g),
        ].map((m) => m[1]);
        const bindings = ids.flatMap((id) =>
          (wikidata[id] || []).map((q) => ({
            sid: { value: id },
            c: { value: `http://www.wikidata.org/entity/${q}` },
          })),
        );
        return respond({
          ok: true,
          status: 200,
          json: async () => ({ results: { bindings } }),
        });
      }
      if (url.includes("musicbrainz")) {
        const id = decodeURIComponent(url).match(/artist\/([A-Za-z0-9]+)/)[1];
        calls.mb.push(id);
        if (wdFail) return respond({ ok: false, status: 503 });
        if (!mb[id]) return respond({ ok: false, status: 404 });
        return respond({
          ok: true,
          status: 200,
          json: async () => ({ relations: [{ artist: { country: mb[id] } }] }),
        });
      }
      reject(new Error("unexpected fetch " + url));
    });
  const document = {
    createElement: () => ({}),
    head: { appendChild() {} },
    body: {},
    title: "",
    querySelector: (sel) => {
      const t = sel.match(/\/track\/([A-Za-z0-9]+)"\]$/);
      if (t && rowTracks[t[1]]) return { closest: () => rowTracks[t[1]] };
      return null;
    },
    querySelectorAll: (sel) =>
      sel === ".main-trackList-trackListRow" ? rows : [],
  };
  const sandbox = {
    Spicetify,
    fetch,
    document,
    console: { ...console, warn() {} },
    MutationObserver: class {
      constructor(cb) {
        observers.push(cb);
      }
      observe() {}
    },
    location: { pathname: "/" },
    setTimeout,
    clearTimeout,
    setInterval: (fn, ms) => setInterval(fn, ms).unref(),
    AbortController,
    URL,
    Promise,
    Date,
    JSON,
    Map,
    Set,
    encodeURIComponent,
    decodeURIComponent,
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox);
  const play = async (item) => {
    Spicetify.Player.data.item = item;
    (listeners.songchange || []).forEach((cb) => cb());
  };
  const clickMenu = async (label, uri) => {
    const item = menus
      .flatMap((m) => [...m.args[1]])
      .find((i) => i.args[0] === label);
    await item.args[1]([uri]);
  };
  return {
    calls,
    play,
    store,
    Spicetify,
    rows,
    clickMenu,
    mutate: () => observers.forEach((cb) => cb()),
  };
}

const track = (uri, title, artists) => ({
  uri,
  name: title,
  album: { name: "Single" },
  artists: artists.map(([id, name]) => ({ uri: `spotify:artist:${id}`, name })),
});

const blockedIds = (env) =>
  Object.entries(JSON.parse(env.store.get("ru-filter:lists")))
    .filter(([, e]) => e.state === "blocked")
    .map(([id]) => id);

(async () => {
  // A: Latin-named artist unknown to Wikidata/MusicBrainz, tagged "russian pop" by Spotify
  {
    const env = makeEnv({ genres: { sf: ["russian pop", "russian hip hop"] } });
    await sleep(400);
    await env.play(track("spotify:track:t1", "ELLA", [["sf", "SUPERFRESH"]]));
    await sleep(1500);
    assert.equal(env.calls.next, 1, "A: should skip");
    assert.match(env.calls.notes.at(-1), /ELLA — Russian genre \(SUPERFRESH\)/);
    const cache = JSON.parse(env.store.get("ru-filter:countries"));
    assert.deepEqual(cache.sf.g, ["RU-G"]);
    console.log("A ok:", env.calls.notes.at(-1));
  }
  // B: Ukrainian artist, ambiguous Cyrillic title, Ukrainian genre tag -> keep playing
  {
    const env = makeEnv({ genres: { ua: ["ukrainian pop"] } });
    await sleep(400);
    await env.play(track("spotify:track:t2", "Холод", [["ua", "Гурт"]]));
    await sleep(2500);
    assert.equal(env.calls.next, 0, "B: should not skip");
    console.log("B ok: Ukrainian track kept");
  }
  // C: batch genres endpoint fails -> per-artist fallback for the playing track
  {
    const env = makeEnv({ genres: { sf: ["russian pop"] }, batchFail: true });
    await sleep(400);
    await env.play(track("spotify:track:t3", "ELLA", [["sf", "SUPERFRESH"]]));
    await sleep(1500);
    assert.equal(env.calls.next, 1, "C: should skip via fallback");
    assert.ok(env.calls.cosmos.some((u) => u.endsWith("/v1/artists/sf")));
    console.log("C ok: fallback used");
  }
  // D: every source down -> no skip, and no retry storm within the backoff window
  {
    const env = makeEnv({ genresFail: true, wdFail: true });
    await sleep(400);
    await env.play(track("spotify:track:t4", "Song", [["x1", "Someone"]]));
    await sleep(1500);
    const n = env.calls.cosmos.length + env.calls.fetch.length;
    await env.play(track("spotify:track:t4", "Song", [["x1", "Someone"]]));
    await sleep(1500);
    assert.equal(env.calls.next, 0, "D: should not skip");
    assert.equal(
      env.calls.cosmos.length + env.calls.fetch.length,
      n,
      "D: no new requests during backoff",
    );
    console.log(`D ok: ${n} requests on first try, none on retry`);
  }
  // E: Wikidata says Russia, genres empty -> "Russian artist"
  {
    const env = makeEnv({ wikidata: { ru1: ["Q159"] } });
    await sleep(400);
    await env.play(track("spotify:track:t5", "Hit", [["ru1", "Star"]]));
    await sleep(1500);
    assert.equal(env.calls.next, 1);
    assert.match(env.calls.notes.at(-1), /Russian artist \(Star\)/);
    console.log("E ok:", env.calls.notes.at(-1));
  }
  // F: Ukrainian citizenship in Wikidata overrides a "russian" genre tag
  {
    const env = makeEnv({
      wikidata: { mix: ["Q212"] },
      genres: { mix: ["russian pop"] },
    });
    await sleep(400);
    await env.play(track("spotify:track:t6", "Hit", [["mix", "Dual"]]));
    await sleep(1500);
    assert.equal(env.calls.next, 0);
    console.log("F ok: UA country overrides russian genre");
  }
  // G: Wikidata hangs; Spotify says "russian pop" -> skipped once the request times out / deadline hits
  {
    const env = makeEnv({ genres: { sf: ["russian pop"] }, wdHang: true });
    await sleep(400);
    const t0 = Date.now();
    await env.play(track("spotify:track:t7", "ELLA", [["sf", "SUPERFRESH"]]));
    while (!env.calls.next && Date.now() - t0 < 9000) await sleep(100);
    const took = Date.now() - t0;
    assert.equal(env.calls.next, 1, "G: should skip despite Wikidata hanging");
    assert.ok(took < 5500, `G: took ${took}ms`);
    console.log(`G ok: skipped after ${took}ms with Wikidata hanging`);
  }
  // H: genre says russian, slow Wikidata (1.5s) says Ukraine -> must wait and NOT skip
  {
    const env = makeEnv({
      genres: { mix: ["russian pop"] },
      wikidata: { mix: ["Q212"] },
      wdDelay: 1500,
    });
    await sleep(400);
    await env.play(track("spotify:track:t8", "Hit", [["mix", "Dual"]]));
    await sleep(3000);
    assert.equal(
      env.calls.next,
      0,
      "H: early genre signal must not skip a Ukrainian artist",
    );
    console.log("H ok: waited for Wikidata, Ukrainian artist kept");
  }
  // I: current song's artist jumps the MusicBrainz queue ahead of prefetched artists
  {
    const env = makeEnv({ mb: { cur: "RU" } });
    await sleep(400);
    env.Spicetify.Queue.nextTracks = ["q1", "q2", "q3", "q4"].map((id) => ({
      contextTrack: track(`spotify:track:${id}`, "x", [[id, id]]),
    }));
    await env.play(track("spotify:track:a0", "Intro", [["a0", "Opener"]]));
    await sleep(200);
    await env.play(track("spotify:track:cur", "Hit", [["cur", "Someone"]]));
    const t0 = Date.now();
    while (!env.calls.next && Date.now() - t0 < 8000) await sleep(100);
    assert.equal(
      env.calls.next,
      1,
      "I: should skip RU artist found via MusicBrainz",
    );
    const pos = env.calls.mb.indexOf("cur");
    assert.ok(
      pos >= 0 && pos <= 2,
      `I: cur was MB request #${pos + 1}: ${env.calls.mb.join(",")}`,
    );
    console.log(
      `I ok: MB order ${env.calls.mb.join(",")}, skipped after ${Date.now() - t0}ms`,
    );
  }
  // J: playlist row dims as soon as Spotify genres arrive, even while Wikidata hangs
  {
    const env = makeEnv({ genres: { sf: ["russian pop"] }, wdHang: true });
    const attrs = {};
    const row = {
      title: "",
      querySelectorAll: () => [
        { getAttribute: () => "/artist/sf", textContent: "SUPERFRESH" },
      ],
      querySelector: (sel) =>
        sel === ".main-trackList-rowTitle" ? { textContent: "ELLA" } : null,
      setAttribute: (k, v) => (attrs[k] = v),
      hasAttribute: (k) => k in attrs,
      removeAttribute: (k) => delete attrs[k],
    };
    env.rows.push(row);
    env.mutate();
    await sleep(400);
    const t0 = Date.now();
    while (!attrs["data-ru-filter"] && Date.now() - t0 < 3000) await sleep(25);
    assert.equal(attrs["data-ru-filter"], "dim", "J: row should be dimmed");
    console.log(
      `J ok: row dimmed ${Date.now() - t0}ms after load, Wikidata still hanging (${row.title})`,
    );
  }
  // K: Web API answers with an error object (rate limit) -> genres come from Spotify metadata
  {
    const env = makeEnv({
      webApiError: true,
      metaGenres: { "3SupErFr3shArt1st00001": ["russian pop"] },
    });
    await sleep(400);
    await env.play(
      track("spotify:track:t9", "ELLA", [
        ["3SupErFr3shArt1st00001", "SUPERFRESH"],
      ]),
    );
    const t0 = Date.now();
    while (!env.calls.next && Date.now() - t0 < 6000) await sleep(100);
    assert.equal(env.calls.next, 1, "K: should skip using metadata genres");
    console.log(
      `K ok: Web API rate-limited, skipped via metadata after ${Date.now() - t0}ms`,
    );
  }
  // L: Block artist on a non-playing track while the Web API errors -> artist read from the row
  {
    const row = {
      querySelectorAll: () => [
        { getAttribute: () => "/artist/sf", textContent: "SUPERFRESH" },
      ],
      querySelector: () => ({ textContent: "ELLA" }),
    };
    const env = makeEnv({ webApiError: true, rowTracks: { tr1: row } });
    await sleep(400);
    await env.clickMenu("Block artist", "spotify:track:tr1");
    assert.deepEqual(blockedIds(env), ["sf"]);
    assert.equal(env.calls.notes.at(-1), "Blocked SUPERFRESH");
    console.log("L ok: blocked from the clicked row:", env.calls.notes.at(-1));
  }
  // M: same, but no row on screen -> artist read from Spotify metadata
  {
    const env = makeEnv({
      webApiError: true,
      metaTracks: {
        "5TrackELLAxXOLOD000002": [
          ["3SupErFr3shArt1st00001", "SUPERFRESH"],
          ["4E11aArt1st00000000002", "ELLA"],
        ],
      },
    });
    await sleep(400);
    await env.clickMenu("Block artist", "spotify:track:5TrackELLAxXOLOD000002");
    assert.deepEqual(blockedIds(env), [
      "3SupErFr3shArt1st00001",
    ]);
    console.log("M ok: blocked via metadata:", env.calls.notes.at(-1));
  }
  // N: nothing works -> notification explains why
  {
    const env = makeEnv({ webApiError: true });
    await sleep(400);
    await env.clickMenu("Block artist", "spotify:track:tr3");
    assert.match(
      env.calls.notes.at(-1),
      /couldn't read this track's artist \(.*404.*429 API rate limit exceeded\)/,
    );
    console.log("N ok:", env.calls.notes.at(-1));
  }
  // O: the reported case: Web API rate-limited, no row on screen -> artist read via Spotify GraphQL
  {
    const env = makeEnv({
      webApiError: true,
      gqlTracks: {
        "5TrackELLAxXOLOD000002": [
          ["3SupErFr3shArt1st00001", "SUPERFRESH"],
          ["4E11aArt1st00000000002", "ELLA"],
        ],
      },
    });
    await sleep(400);
    await env.clickMenu("Block artist", "spotify:track:5TrackELLAxXOLOD000002");
    assert.deepEqual(blockedIds(env), [
      "3SupErFr3shArt1st00001",
    ]);
    assert.equal(env.calls.notes.at(-1), "Blocked SUPERFRESH");
    assert.deepEqual(env.calls.gql, ["queryTrackArtists"]);
    assert.ok(!env.calls.cosmos.some((u) => u.includes("/v1/tracks/")));
    console.log("O ok: blocked via GraphQL:", env.calls.notes.at(-1));
  }
  // P: lists saved by an older version convert to the timestamped map
  {
    const env = makeEnv({
      stored: {
        "ru-filter:blocked": JSON.stringify(["old1"]),
        "ru-filter:allowed": JSON.stringify(["ok1"]),
        "ru-filter:names": JSON.stringify({ old1: "Old Band" }),
      },
    });
    await sleep(400);
    assert.deepEqual(JSON.parse(env.store.get("ru-filter:lists")), {
      old1: { state: "blocked", name: "Old Band", t: 0 },
      ok1: { state: "allowed", name: "", t: 0 },
    });
    assert.deepEqual(JSON.parse(env.store.get("ru-filter:blocked")), ["old1"]);
    assert.deepEqual(JSON.parse(env.store.get("ru-filter:allowed")), ["ok1"]);
    await env.play(track("spotify:track:p1", "Song", [["old1", "Old Band"]]));
    await sleep(300);
    assert.equal(env.calls.next, 1, "P: converted block still skips");
    console.log("P ok: old lists converted");
  }
  // P2: an id added to the legacy array by an older version is merged in
  {
    const env = makeEnv({
      stored: {
        "ru-filter:lists": JSON.stringify({
          a1: { state: "allowed", name: "A", t: 5 },
        }),
        "ru-filter:blocked": JSON.stringify(["extra1"]),
        "ru-filter:allowed": JSON.stringify(["a1"]),
      },
    });
    await sleep(400);
    assert.deepEqual(JSON.parse(env.store.get("ru-filter:lists")), {
      a1: { state: "allowed", name: "A", t: 5 },
      extra1: { state: "blocked", name: "", t: 0 },
    });
    await env.play(track("spotify:track:p2", "Song", [["extra1", "X"]]));
    await sleep(300);
    assert.equal(env.calls.next, 1, "P2: legacy-only block still skips");
    console.log("P2 ok: legacy extras merged");
  }
  // Q: Reset keeps a timestamped "auto" entry so the reset can reach the server
  {
    const row = {
      querySelectorAll: () => [
        { getAttribute: () => "/artist/sf", textContent: "SUPERFRESH" },
      ],
      querySelector: () => ({ textContent: "ELLA" }),
    };
    const env = makeEnv({ rowTracks: { tr1: row } });
    await sleep(400);
    await env.clickMenu("Block artist", "spotify:track:tr1");
    await env.clickMenu("Reset artist (automatic)", "spotify:track:tr1");
    const entry = JSON.parse(env.store.get("ru-filter:lists")).sf;
    assert.equal(entry.state, "auto");
    assert.ok(entry.t > 0);
    assert.deepEqual(blockedIds(env), []);
    console.log("Q ok: reset stored as auto");
  }
  // R: startup sync pulls a block made elsewhere (e.g. from Telegram)
{
  const syncServer = {
    lists: { tg1: { state: "blocked", name: "From Phone", t: 2000 } },
  };
  const env = makeEnv({
    syncServer,
    stored: {
      "ru-filter:sync": JSON.stringify({
        url: "https://sync.test/",
        token: "s3cret",
      }),
    },
  });
  await sleep(400);
  assert.equal(env.calls.sync[0].url, "https://sync.test/lists");
  assert.equal(env.calls.sync[0].headers.Authorization, "Bearer s3cret");
  assert.equal(
    JSON.parse(env.store.get("ru-filter:lists")).tg1.state,
    "blocked",
  );
  await env.play(track("spotify:track:r1", "Song", [["tg1", "From Phone"]]));
  await sleep(300);
  assert.equal(env.calls.next, 1, "R: synced block skips");
  console.log("R ok: block from the server applied");
}
// S: a local block reaches the server about 2 s later
{
  const syncServer = { lists: {} };
  const row = {
    querySelectorAll: () => [
      { getAttribute: () => "/artist/sf", textContent: "SUPERFRESH" },
    ],
    querySelector: () => ({ textContent: "ELLA" }),
  };
  const env = makeEnv({
    syncServer,
    rowTracks: { tr1: row },
    stored: {
      "ru-filter:sync": JSON.stringify({
        url: "https://sync.test",
        token: "t",
      }),
    },
  });
  await sleep(400);
  await env.clickMenu("Block artist", "spotify:track:tr1");
  await sleep(2300);
  assert.equal(syncServer.lists.sf?.state, "blocked");
  console.log("S ok: local block pushed to the server");
}
// T: no sync settings -> no sync requests at all
{
  const env = makeEnv({});
  await sleep(400);
  assert.equal(env.calls.sync.length, 0);
  console.log("T ok: sync is off by default");
}
// U: full storage at startup doesn't stop filtering
{
  const env = makeEnv({
    storageFull: true,
    stored: { "ru-filter:blocked": JSON.stringify(["full1"]) },
  });
  await sleep(400);
  await env.play(track("spotify:track:u1", "Song", [["full1", "Full"]]));
  await sleep(300);
  assert.equal(env.calls.next, 1, "U: still skips with full storage");
  console.log("U ok: full storage doesn't stop filtering");
}
console.log("ALL HARNESS SCENARIOS PASSED");
})().catch((e) => {
  console.error("HARNESS FAILED:", e.message);
  process.exit(1);
});
