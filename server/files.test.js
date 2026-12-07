const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readJson, writeJsonAtomic } = require("./files.js");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ru-skipper-"));

test("writeJsonAtomic round-trips and uses mode 600", () => {
  const file = path.join(tmp(), "x.json");
  writeJsonAtomic(file, { a: 1 });
  assert.deepEqual(readJson(file, null), { a: 1 });
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("readJson returns the fallback for a missing file", () => {
  assert.deepEqual(readJson(path.join(tmp(), "missing.json"), { d: 1 }), {
    d: 1,
  });
});

test("readJson moves a corrupt file aside", () => {
  const dir = tmp();
  const file = path.join(dir, "bad.json");
  fs.writeFileSync(file, "{not json");
  assert.deepEqual(readJson(file, {}), {});
  assert.equal(fs.existsSync(file), false);
  assert.ok(fs.readdirSync(dir).some((f) => f.startsWith("bad.json.corrupt-")));
});
