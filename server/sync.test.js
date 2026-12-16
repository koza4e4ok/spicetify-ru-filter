const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createSyncServer, SPOTIFY_ORIGIN } = require("./sync.js");
const { createListStore } = require("./lists.js");
const http = require("node:http");

const A = "3SupErFr3shArt1st00001";

async function start() {
  const lists = createListStore(
    path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ru-sync-")), "lists.json"),
    () => 10,
  );
  let changes = 0;
  const server = createSyncServer({
    lists,
    token: "secret",
    onChange: () => changes++,
    log: () => {},
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { lists, server, base, changes: () => changes };
}
const auth = { Authorization: "Bearer secret" };

test("rejects requests without the token", async () => {
  const s = await start();
  assert.equal((await fetch(`${s.base}/lists`)).status, 401);
  assert.equal(
    (
      await fetch(`${s.base}/lists`, {
        headers: { Authorization: "Bearer nope!!" },
      })
    ).status,
    401,
  );
  s.server.close();
});

test("POST merges and returns the merged lists", async () => {
  const s = await start();
  s.lists.set(A, "blocked", "SUPERFRESH");
  const res = await fetch(`${s.base}/lists`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ [A]: { state: "auto", name: "SUPERFRESH", t: 99 } }),
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json())[A].state, "auto");
  assert.equal(s.changes(), 1);
  const get = await fetch(`${s.base}/lists`, { headers: auth });
  assert.equal((await get.json())[A].t, 99);
  s.server.close();
});

test("CORS answers only the Spotify desktop origin", async () => {
  const s = await start();
  const ok = await fetch(`${s.base}/lists`, {
    method: "OPTIONS",
    headers: { Origin: SPOTIFY_ORIGIN },
  });
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get("access-control-allow-origin"), SPOTIFY_ORIGIN);
  const other = await fetch(`${s.base}/lists`, {
    method: "OPTIONS",
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(other.headers.get("access-control-allow-origin"), null);
  s.server.close();
});

test("preflight allows private network access for the Spotify origin", async () => {
  const s = await start();
  const headers = {
    Origin: SPOTIFY_ORIGIN,
    "Access-Control-Request-Private-Network": "true",
  };
  const ok = await fetch(`${s.base}/lists`, { method: "OPTIONS", headers });
  assert.equal(ok.headers.get("access-control-allow-private-network"), "true");
  const other = await fetch(`${s.base}/lists`, {
    method: "OPTIONS",
    headers: { ...headers, Origin: "https://evil.example" },
  });
  assert.equal(other.headers.get("access-control-allow-private-network"), null);
  s.server.close();
});

test("invalid JSON is rejected", async () => {
  const s = await start();
  const res = await fetch(`${s.base}/lists`, {
    method: "POST",
    headers: auth,
    body: "{",
  });
  assert.equal(res.status, 400);
  s.server.close();
});

function raw(base, { method = "GET", path: p = "/lists", headers = {}, body }) {
  const { port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, method, path: p, headers },
      (res) => {
        res.resume();
        res.on("end", () => resolve(res));
      },
    );
    req.on("error", reject);
    if (body) for (const chunk of body) req.write(chunk);
    req.end();
  });
}

test("refuses to start without a token", () => {
  for (const token of [undefined, ""])
    assert.throws(() => createSyncServer({ lists: {}, token }));
});

test("a malformed request path gets 400 instead of crashing", async () => {
  const s = await start();
  assert.equal((await raw(s.base, { path: "//" })).statusCode, 400);
  assert.equal((await fetch(`${s.base}/lists`, { headers: auth })).status, 200);
  s.server.close();
});

test("bodies over 1 MB get a 413 the client can read", async () => {
  const s = await start();
  const big = "x".repeat(1024 * 1024 + 1);
  const res = await fetch(`${s.base}/lists`, {
    method: "POST",
    headers: { ...auth, Origin: SPOTIFY_ORIGIN },
    body: big,
  });
  assert.equal(res.status, 413);
  assert.equal(res.headers.get("access-control-allow-origin"), SPOTIFY_ORIGIN);
  const chunk = Buffer.alloc(256 * 1024, 120);
  const streamed = await raw(s.base, {
    method: "POST",
    headers: auth,
    body: Array(5).fill(chunk),
  });
  assert.equal(streamed.statusCode, 413);
  assert.equal((await fetch(`${s.base}/lists`, { headers: auth })).status, 200);
  s.server.close();
});

test("a failed save answers 500 and keeps serving", async () => {
  const s = await start();
  s.lists.merge = () => {
    throw new Error("ENOSPC");
  };
  const res = await fetch(`${s.base}/lists`, {
    method: "POST",
    headers: auth,
    body: JSON.stringify({}),
  });
  assert.equal(res.status, 500);
  assert.equal((await fetch(`${s.base}/lists`, { headers: auth })).status, 200);
  s.server.close();
});

test("GET /status returns the status callback's object behind the token", async () => {
  const lists = createListStore(
    path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ru-sync-")), "lists.json"),
    () => 10,
  );
  const server = createSyncServer({
    lists,
    token: "secret",
    status: () => ({ skipping: "quota", quotaUntil: 5 }),
    log: () => {},
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(`${base}/status`)).status, 401);
  const res = await fetch(`${base}/status`, { headers: auth });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { skipping: "quota", quotaUntil: 5 });
  assert.equal(
    (await fetch(`${base}/status`, { method: "POST", headers: auth })).status,
    405,
  );
  server.close();
});
