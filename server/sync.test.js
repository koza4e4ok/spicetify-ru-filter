const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createSyncServer, SPOTIFY_ORIGIN } = require("./sync.js");
const { createListStore } = require("./lists.js");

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
