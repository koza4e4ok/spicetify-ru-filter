const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createLookup } = require("./lookup.js");
const { createHealth } = require("./health.js");

const cacheFile = () =>
  path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ru-lookup-")), "cache.json");

function fakeFetch({ wikidata = {}, mb = {}, wdFail = false }) {
  const calls = [];
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const fetch = async (url) => {
    calls.push(url);
    if (url.includes("wikidata")) {
      if (wdFail) return { ok: false, status: 503 };
      const ids = [
        ...decodeURIComponent(url).matchAll(/"([A-Za-z0-9]+)"/g),
      ].map((m) => m[1]);
      const bindings = ids.flatMap((id) =>
        (wikidata[id] || []).map((q) => ({
          sid: { value: id },
          c: { value: `http://www.wikidata.org/entity/${q}` },
        })),
      );
      return ok({ results: { bindings } });
    }
    const id = decodeURIComponent(url).match(/artist\/([A-Za-z0-9]+)/)[1];
    return mb[id]
      ? ok({ relations: [{ artist: { country: mb[id] } }] })
      : { ok: false, status: 404 };
  };
  return { fetch, calls };
}

const make = (opts, file = cacheFile()) => {
  const f = fakeFetch(opts);
  const lookup = createLookup({
    fetch: f.fetch,
    cacheFile: file,
    health: createHealth(),
    mbIntervalMs: 0,
  });
  return { ...lookup, calls: f.calls, file };
};

test("Wikidata citizenship maps to RU and UA", async () => {
  const l = make({ wikidata: { ru1: ["Q159"], ua1: ["Q212", "Q159"] } });
  await l.lookup(["ru1", "ua1"], { urgent: true });
  assert.deepEqual(l.countriesOf("ru1"), ["RU"]);
  assert.deepEqual(l.countriesOf("ua1"), ["UA", "RU"]);
  assert.equal(l.calls.length, 1);
});

test("falls back to MusicBrainz when Wikidata has nothing", async () => {
  const l = make({ mb: { mb1: "RU" } });
  await l.lookup(["mb1", "none1"]);
  assert.deepEqual(l.countriesOf("mb1"), ["RU"]);
  assert.deepEqual(l.countriesOf("none1"), []);
});

test("a failed lookup isn't retried within 5 minutes", async () => {
  const l = make({ wdFail: true });
  await l.lookup(["x1"]);
  assert.equal(l.countriesOf("x1"), undefined);
  await l.lookup(["x1"]);
  assert.equal(l.calls.length, 1);
});

test("cache survives a restart", async () => {
  const first = make({ wikidata: { ru1: ["Q159"] } });
  await first.lookup(["ru1"]);
  first.flush();
  const second = make({}, first.file);
  assert.deepEqual(second.countriesOf("ru1"), ["RU"]);
  await second.lookup(["ru1"]);
  assert.equal(second.calls.length, 0);
});
