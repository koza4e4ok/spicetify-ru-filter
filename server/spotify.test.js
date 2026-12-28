const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  createSpotify,
  SpotifyError,
  AuthRevokedError,
} = require("./spotify.js");

const json = (status, body, headers = {}) =>
  new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });

function make(routes) {
  const calls = [];
  const saved = [];
  const fetch = async (url, opts = {}) => {
    calls.push({ url, opts });
    const handler = routes.find(([pattern]) => url.includes(pattern));
    if (!handler) throw new Error("unexpected " + url);
    return handler[1](
      opts,
      calls.filter((c) => c.url.includes(handler[0])).length,
    );
  };
  const spotify = createSpotify({
    fetch,
    clientId: "cid",
    getRefreshToken: () => saved.at(-1) || "r0",
    saveRefreshToken: (t) => saved.push(t),
  });
  return { spotify, calls, saved };
}

const TOKEN = [
  "accounts.spotify.com",
  () =>
    json(200, { access_token: "a1", expires_in: 3600, refresh_token: "r1" }),
];

test("refreshes once, reuses the token and saves a rotated refresh token", async () => {
  const { spotify, calls, saved } = make([
    TOKEN,
    [
      "/me/player/currently-playing",
      () => json(200, { is_playing: true, item: { uri: "spotify:track:x" } }),
    ],
  ]);
  assert.deepEqual(await spotify.current(), {
    playing: true,
    item: { uri: "spotify:track:x" },
    progressMs: null,
  });
  await spotify.current();
  assert.equal(calls.filter((c) => c.url.includes("accounts")).length, 1);
  assert.deepEqual(saved, ["r1"]);
  assert.match(String(calls[0].opts.body), /client_id=cid/);
  assert.equal(calls[1].opts.headers.Authorization, "Bearer a1");
});

test("204 means nothing is playing", async () => {
  const { spotify } = make([
    TOKEN,
    ["currently-playing", () => json(204, null)],
  ]);
  assert.equal(await spotify.current(), null);
});

test("a plain-text body (POST /me/player/next) isn't parsed as JSON", async () => {
  const { spotify } = make([
    TOKEN,
    [
      "/me/player/next",
      () =>
        new Response("TkzNbyZqZk", {
          status: 200,
          headers: { "Content-Type": "text/plain" },
        }),
    ],
  ]);
  assert.equal(await spotify.next(), null);
});

test("current() reports progress; devices() lists the open devices", async () => {
  const { spotify } = make([
    TOKEN,
    [
      "currently-playing",
      () =>
        json(200, { is_playing: true, progress_ms: 1234, item: { uri: "u" } }),
    ],
    [
      "/me/player/devices",
      () => json(200, { devices: [{ type: "Computer", name: "Mac" }] }),
    ],
  ]);
  assert.equal((await spotify.current()).progressMs, 1234);
  assert.deepEqual(await spotify.devices(), [
    { type: "Computer", name: "Mac" },
  ]);
});

test("401 refreshes the token and retries once", async () => {
  const { spotify, calls } = make([
    TOKEN,
    [
      "/me/player/next",
      (_, n) => (n === 1 ? json(401, { error: {} }) : json(204, null)),
    ],
  ]);
  await spotify.next();
  assert.equal(calls.filter((c) => c.url.includes("accounts")).length, 2);
});

test("429 throws SpotifyError with Retry-After in ms", async () => {
  const { spotify } = make([
    TOKEN,
    ["/me/player/queue", () => json(429, {}, { "Retry-After": "7" })],
  ]);
  await assert.rejects(
    spotify.queue(),
    (e) => e instanceof SpotifyError && e.retryAfterMs === 7000,
  );
});

test("a refused command carries Spotify's reason", async () => {
  const { spotify } = make([
    TOKEN,
    [
      "/me/player/next",
      () =>
        json(403, {
          error: {
            status: 403,
            message: "Player command failed: Restriction violated",
            reason: "UNKNOWN",
          },
        }),
    ],
  ]);
  await assert.rejects(spotify.next(), {
    status: 403,
    reason: "Player command failed: Restriction violated, UNKNOWN",
  });
});

test("invalid_grant throws AuthRevokedError", async () => {
  const { spotify } = make([
    ["accounts.spotify.com", () => json(400, { error: "invalid_grant" })],
  ]);
  await assert.rejects(spotify.current(), AuthRevokedError);
});

test("concurrent requests share one token refresh", async () => {
  const { spotify, calls } = make([
    TOKEN,
    ["/me/player/queue", () => json(200, { queue: [] })],
    ["/me/player/currently-playing", () => json(204, null)],
  ]);
  await Promise.all([spotify.current(), spotify.queue()]);
  assert.equal(
    calls.filter((c) => c.url.includes("accounts.spotify.com")).length,
    1,
  );
});

test("429 with Retry-After 0 still backs off", async () => {
  const { spotify } = make([
    TOKEN,
    ["/me/player/next", () => json(429, {}, { "Retry-After": "0" })],
  ]);
  await assert.rejects(
    spotify.next(),
    (e) => e instanceof SpotifyError && e.retryAfterMs === 5000,
  );
});

test("a failing refresh-token save doesn't fail the request", async () => {
  const used = [];
  const fetch = async (url, opts = {}) => {
    if (url.includes("accounts")) {
      used.push(String(opts.body));
      return json(200, {
        access_token: "a1",
        expires_in: 30,
        refresh_token: "r1",
      });
    }
    return json(200, { is_playing: true, item: null });
  };
  let current = "r0";
  const spotify = createSpotify({
    fetch,
    clientId: "cid",
    getRefreshToken: () => current,
    saveRefreshToken: (t) => {
      current = t;
      throw new Error("disk full");
    },
  });
  assert.deepEqual(await spotify.current(), {
    playing: true,
    item: null,
    progressMs: null,
  });
  await spotify.current();
  assert.match(used[0], /refresh_token=r0/);
  assert.match(used[1], /refresh_token=r1/);
});
