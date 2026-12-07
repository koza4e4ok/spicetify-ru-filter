const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createBot } = require("./bot.js");

const A = "3SupErFr3shArt1st00001";
const T = "5TrackELLAxXOLOD000002";

function setup({ playing = null, buttons } = {}) {
  const sent = [];
  const edits = [];
  const store = {};
  const state = { paused: false, rechecks: 0 };
  const telegram = {
    send: async (text, buttons) => sent.push({ text, buttons }),
    edit: async (id, text) => edits.push({ id, text }),
    answer: async () => {},
  };
  const lists = {
    get: (id) => store[id],
    set: (id, s, name) => (store[id] = { state: s, name, t: 1 }),
    all: () => store,
  };
  const skipper = {
    nowPlaying: () => playing,
    recheck: () => state.rechecks++,
    setPaused: (v) => (state.paused = v),
    isPaused: () => state.paused,
    stats: () => ({ day: "", skips: 0 }),
  };
  const spotify = {
    track: async (id) => ({ id, artists: [{ id: A, name: "SUPERFRESH" }] }),
    artist: async (id) => ({ id, name: "SUPERFRESH" }),
  };
  let clock = 0;
  const bot = createBot({
    telegram,
    lists,
    skipper,
    spotify,
    health: { summary: () => "ok" },
    now: () => clock,
    buttons,
  });
  const msg = (text) => bot.handle({ message: { chat: { id: 1 }, text } });
  return { bot, msg, sent, edits, store, state, tick: (ms) => (clock += ms) };
}

test("/block without a link blocks the artist playing now", async () => {
  const s = setup({
    playing: { title: "ELLA", artists: [{ id: A, name: "SUPERFRESH" }] },
  });
  await s.msg("/block");
  assert.equal(s.store[A].state, "blocked");
  assert.equal(s.state.rechecks, 1);
  assert.equal(s.sent[0].text, "Blocked SUPERFRESH.");
});

test("/block with nothing playing explains what to do", async () => {
  const s = setup();
  await s.msg("/block");
  assert.match(s.sent[0].text, /Nothing is playing/);
});

test("/allow with a song link allows the song's artist", async () => {
  const s = setup();
  await s.msg(`/allow https://open.spotify.com/track/${T}`);
  assert.equal(s.store[A].state, "allowed");
});

test("a shared link gets Block / Allow buttons; the button applies", async () => {
  const s = setup();
  await s.msg(`https://open.spotify.com/artist/${A}`);
  assert.deepEqual(s.sent[0].buttons, [
    ["Block artist", `block:${A}`],
    ["Allow artist", `allow:${A}`],
  ]);
  await s.bot.handle({
    callback_query: {
      id: "q",
      data: `block:${A}`,
      message: { message_id: 5, text: "SUPERFRESH", chat: { id: 1 } },
    },
  });
  assert.equal(s.store[A].state, "blocked");
  assert.match(s.edits[0].text, /Blocked SUPERFRESH/);
});

test("skip message has an Allow button", async () => {
  const s = setup();
  s.bot.skipped({
    track: { title: "ELLA", artists: [{ id: A, name: "SUPERFRESH" }] },
    result: { reason: "Russian artist", artist: "SUPERFRESH" },
    artist: { id: A, name: "SUPERFRESH" },
    dryRun: false,
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(s.sent[0].text, "Skipped ELLA — SUPERFRESH (Russian artist)");
  assert.deepEqual(s.sent[0].buttons, [["Allow artist", `allow:${A}`]]);
});

test("in send-only mode the skip message has no buttons", async () => {
  const s = setup({ buttons: false });
  s.bot.skipped({
    track: { title: "ELLA", artists: [{ id: A, name: "SUPERFRESH" }] },
    result: { reason: "Russian artist", artist: "SUPERFRESH" },
    artist: { id: A, name: "SUPERFRESH" },
    dryRun: true,
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(s.sent[0].text, "Would skip ELLA — SUPERFRESH (Russian artist)");
  assert.deepEqual(s.sent[0].buttons, []);
});

test("alerts of one kind are sent at most once an hour", async () => {
  const s = setup();
  s.bot.alert("auth", "x");
  s.bot.alert("auth", "x");
  s.tick(61 * 60 * 1000);
  s.bot.alert("auth", "x");
  await new Promise((r) => setImmediate(r));
  assert.equal(s.sent.length, 2);
});

test("/pause and /resume toggle skipping", async () => {
  const s = setup();
  await s.msg("/pause");
  assert.equal(s.state.paused, true);
  await s.msg("/resume");
  assert.equal(s.state.paused, false);
});

function tapEvent(data) {
  return {
    callback_query: {
      id: "q",
      data,
      message: { message_id: 5, text: "SUPERFRESH", chat: { id: 1 } },
    },
  };
}

function build(overrides = {}) {
  const sent = [];
  const edits = [];
  const logged = [];
  const sets = [];
  const telegram = {
    send: async (text, buttons) => sent.push({ text, buttons }),
    edit: async (id, text) => edits.push({ id, text }),
    answer: async () => {},
    ...overrides.telegram,
  };
  const bot = createBot({
    telegram,
    lists: {
      get: () => undefined,
      set: (...args) => sets.push(args),
      all: () => ({}),
      ...overrides.lists,
    },
    skipper: { recheck() {}, nowPlaying: () => null },
    spotify: { artist: async () => ({ name: "X" }), ...overrides.spotify },
    health: { summary: () => "ok" },
    log: (...args) => logged.push(args),
  });
  return { bot, sent, edits, logged, sets };
}

test("/lists is sent in chunks of at most 4000 characters", async () => {
  const store = {};
  for (let i = 0; i < 600; i++)
    store[`id${i}`] = { state: "blocked", name: `Artist Number ${i}`, t: 1 };
  const s = build({ lists: { all: () => store } });
  await s.bot.handle({ message: { chat: { id: 1 }, text: "/lists" } });
  assert.ok(s.sent.length > 1);
  for (const m of s.sent) assert.ok(m.text.length <= 4000);
  const lines = s.sent.flatMap((m) => m.text.split("\n"));
  for (let i = 0; i < 600; i++)
    assert.equal(lines.filter((l) => l === `Artist Number ${i}`).length, 1);
});

test("a throwing lists.set from a button is logged and answered generically", async () => {
  const answers = [];
  const s = build({
    telegram: { answer: async (id, t) => answers.push(t) },
    lists: {
      set: () => {
        throw new Error("disk full");
      },
    },
  });
  await s.bot.handle(tapEvent(`block:${A}`));
  assert.equal(answers.length, 1);
  assert.equal(s.sent[0].text, "Couldn't save the list. Check the server log.");
  assert.equal(s.logged[0][1].message, "disk full");
});

test("a rejecting answer does not stop the confirmation edit", async () => {
  const s = build({
    telegram: {
      answer: async () => {
        throw new Error("query is too old");
      },
    },
  });
  await s.bot.handle(tapEvent(`block:${A}`));
  assert.match(s.edits[0].text, /Blocked/);
});

test("other handler errors are generic", async () => {
  const failing = build({
    spotify: {
      artist: async () => {
        throw new Error("secret detail");
      },
    },
  });
  await failing.bot.handle({
    message: { chat: { id: 1 }, text: `https://open.spotify.com/artist/${A}` },
  });
  assert.equal(
    failing.sent[0].text,
    "Something went wrong. Check the server log.",
  );
});

test("a button tap after a restart looks the artist name up", async () => {
  const s = build();
  await s.bot.handle(tapEvent(`block:${A}`));
  assert.deepEqual(s.sets[0], [A, "blocked", "X"]);
});

test("a failed alert send does not suppress the next alert", async () => {
  let calls = 0;
  const s = build({
    telegram: {
      send: async (text) => {
        calls++;
        if (calls === 1) throw new Error("network");
      },
    },
  });
  s.bot.alert("auth", "x");
  await new Promise((r) => setImmediate(r));
  s.bot.alert("auth", "x");
  await new Promise((r) => setImmediate(r));
  assert.equal(calls, 2);
});

test("skipped never throws and omits the button without an artist", async () => {
  const s = build();
  assert.doesNotThrow(() =>
    s.bot.skipped({
      track: { title: "ELLA", artists: [] },
      result: { reason: "Russian artist", artist: "SUPERFRESH" },
      dryRun: false,
    }),
  );
  await new Promise((r) => setImmediate(r));
  assert.equal(s.sent[0].text, "Skipped ELLA — SUPERFRESH (Russian artist)");
  assert.deepEqual(s.sent[0].buttons, []);
});
