const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHome } = require("./home.js");

function make(status, body) {
  const calls = [];
  const home = createHome({
    fetch: async (url, opts) => {
      calls.push({ url, opts });
      return new Response(JSON.stringify(body), { status });
    },
    url: "http://tablet:8765/",
    token: "tok",
  });
  return { home, calls };
}

test("skipSong sends the song and the token", async () => {
  const { home, calls } = make(200, { skipped: true });
  assert.equal(await home.skipSong({ title: "Song", artist: "Star" }), true);
  assert.equal(calls[0].url, "http://tablet:8765/sonos/skip-song");
  assert.equal(calls[0].opts.headers.Authorization, "Bearer tok");
  assert.deepEqual(JSON.parse(calls[0].opts.body), {
    title: "Song",
    artist: "Star",
  });
});

test("skipSong is false when the Sonos plays something else", async () => {
  const { home } = make(200, { skipped: false });
  assert.equal(await home.skipSong({ title: "Song", artist: "Star" }), false);
});

test("skipSong throws when home-mcp answers with an error", async () => {
  const { home } = make(401, { error: "unauthorized" });
  await assert.rejects(home.skipSong({ title: "S", artist: "A" }), /401/);
});
