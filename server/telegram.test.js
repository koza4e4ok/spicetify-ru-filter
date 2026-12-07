const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  parseSpotifyRef,
  parseCommand,
  createTelegram,
} = require("./telegram.js");

const ID = "5TrackELLAxXOLOD000002";

test("parseSpotifyRef reads links and URIs", () => {
  assert.deepEqual(
    parseSpotifyRef(`https://open.spotify.com/track/${ID}?si=abc`),
    { type: "track", id: ID },
  );
  assert.deepEqual(
    parseSpotifyRef(`https://open.spotify.com/intl-de/artist/${ID}`),
    { type: "artist", id: ID },
  );
  assert.deepEqual(parseSpotifyRef(`spotify:artist:${ID}`), {
    type: "artist",
    id: ID,
  });
  assert.equal(parseSpotifyRef("hello"), null);
  assert.equal(parseSpotifyRef("https://open.spotify.com/album/" + ID), null);
});

test("parseCommand splits command and argument", () => {
  assert.deepEqual(parseCommand("/block"), { cmd: "block", arg: "" });
  assert.deepEqual(parseCommand("/Block@ReiBot  https://x "), {
    cmd: "block",
    arg: "https://x",
  });
  assert.equal(parseCommand("block it"), null);
});

test("pollOnce only passes the owner's updates and advances the offset", async () => {
  const bodies = [];
  const fetch = async (url, opts) => {
    bodies.push(JSON.parse(opts.body));
    const result =
      bodies.length === 1
        ? [
            { update_id: 10, message: { chat: { id: 111 }, text: "/status" } },
            { update_id: 11, message: { chat: { id: 999 }, text: "/block" } },
          ]
        : [];
    return new Response(JSON.stringify({ ok: true, result }));
  };
  const seen = [];
  const tg = createTelegram({ fetch, token: "T", chatId: "111" });
  await tg.pollOnce(async (u) => seen.push(u.update_id));
  await tg.pollOnce(async () => {});
  assert.deepEqual(seen, [10]);
  assert.equal(bodies[1].offset, 12);
});

test("a non-JSON response reports the method and status", async () => {
  const fetch = async () =>
    new Response("<html>Bad Gateway</html>", { status: 502 });
  const tg = createTelegram({ fetch, token: "T", chatId: "111" });
  await assert.rejects(() => tg.send("hi"), /Telegram sendMessage 502/);
});
