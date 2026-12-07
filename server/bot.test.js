const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createBot } = require("./bot.js");

const A = "3SupErFr3shArt1st00001";
const T = "5TrackELLAxXOLOD000002";

function setup({ playing = null } = {}) {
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
