const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createListStore, sanitize } = require("./lists.js");

const A = "3SupErFr3shArt1st00001";
const B = "4E11aArt1st00000000002";
const file = () =>
  path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ru-lists-")), "lists.json");

test("set persists and reloads", () => {
  const f = file();
  createListStore(f, () => 100).set(A, "blocked", "SUPERFRESH");
  const again = createListStore(f);
  assert.deepEqual(again.get(A), {
    state: "blocked",
    name: "SUPERFRESH",
    t: 100,
  });
  assert.deepEqual([...again.sets().blocked], [A]);
});

test("merge takes newer entries and reports changes", () => {
  const store = createListStore(file(), () => 10);
  store.set(A, "blocked", "SUPERFRESH");
  assert.equal(store.merge({ A_old: {} }), false);
  assert.equal(
    store.merge({ [A]: { state: "auto", name: "SUPERFRESH", t: 5 } }),
    false,
  );
  assert.equal(
    store.merge({ [A]: { state: "auto", name: "SUPERFRESH", t: 50 } }),
    true,
  );
  assert.equal(store.get(A).state, "auto");
  assert.deepEqual([...store.sets().blocked], []);
});

test("sanitize drops malformed entries", () => {
  assert.deepEqual(
    sanitize({
      short: { state: "blocked", name: "x", t: 1 },
      [A]: { state: "evil", name: "x", t: 1 },
      [B]: { state: "allowed", name: "y".repeat(300), t: "1" },
    }),
    {},
  );
  assert.deepEqual(sanitize({ [B]: { state: "allowed", t: 2 } }), {
    [B]: { state: "allowed", name: "", t: 2 },
  });
  assert.deepEqual(sanitize([1, 2]), {});
  assert.equal(
    sanitize({ [A]: { state: "blocked", name: "n".repeat(300), t: 1 } })[A].name
      .length,
    200,
  );
});
