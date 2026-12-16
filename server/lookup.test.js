const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createLookup } = require("./lookup.js");
const { createHealth } = require("./health.js");

const cacheFile = () =>
  path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ru-lookup-")), "cache.json");

function fakeFetch({
  wikidata = {},
  mb = {},
  wdFail = false,
  wdDelay = 0,
  mbBusy = 0,
}) {
  const calls = [];
  const ok = (body) => ({ ok: true, status: 200, json: async () => body });
  const fetch = async (url) => {
    calls.push(url);
    if (url.includes("wikidata")) {
      if (wdDelay) await new Promise((r) => setTimeout(r, wdDelay));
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
    if (mbBusy > 0) {
      mbBusy--;
      return { ok: false, status: 503 };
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
  const health = createHealth();
  const logs = [];
  const lookup = createLookup({
    fetch: f.fetch,
    cacheFile: file,
    health,
    mbIntervalMs: 0,
    mbBusyRetryMs: 0,
    log: (line) => logs.push(line),
  });
  return { ...lookup, calls: f.calls, file, health, logs };
};

test("Wikidata citizenship maps to RU and UA", async () => {
  const l = make({
    wikidata: {
      ruArtist00000000000001: ["Q159"],
      uaArtist00000000000002: ["Q212", "Q159"],
    },
  });
  await l.lookup(["ruArtist00000000000001", "uaArtist00000000000002"], {
    urgent: true,
  });
  assert.deepEqual(l.countriesOf("ruArtist00000000000001"), ["RU"]);
  assert.deepEqual(l.countriesOf("uaArtist00000000000002"), ["UA", "RU"]);
  assert.equal(l.calls.length, 1);
});

test("falls back to MusicBrainz when Wikidata has nothing", async () => {
  const l = make({ mb: { mbArtist00000000000003: "RU" } });
  await l.lookup(["mbArtist00000000000003", "noneArtist000000000004"]);
  assert.deepEqual(l.countriesOf("mbArtist00000000000003"), ["RU"]);
  assert.deepEqual(l.countriesOf("noneArtist000000000004"), []);
});

test("a failed lookup isn't retried within 5 minutes", async () => {
  const l = make({ wdFail: true });
  await l.lookup(["xArtist000000000000005"]);
  assert.equal(l.countriesOf("xArtist000000000000005"), undefined);
  await l.lookup(["xArtist000000000000005"]);
  assert.equal(l.calls.length, 1);
});

test("a failed Wikidata lookup is logged", async () => {
  const l = make({ wdFail: true });
  await l.lookup(["xArtist000000000000007"]);
  assert.deepEqual(l.logs, ["[lookup] Wikidata: query.wikidata.org 503"]);
});

test("cache survives a restart", async () => {
  const first = make({ wikidata: { ruArtist00000000000001: ["Q159"] } });
  await first.lookup(["ruArtist00000000000001"]);
  first.flush();
  const second = make({}, first.file);
  assert.deepEqual(second.countriesOf("ruArtist00000000000001"), ["RU"]);
  await second.lookup(["ruArtist00000000000001"]);
  assert.equal(second.calls.length, 0);
});

test("a cache write failure is recorded and doesn't crash", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ru-lookup-"));
  const l = make(
    { wikidata: { ruArtist00000000000001: ["Q159"] } },
    path.join(dir, "missing", "cache.json"),
  );
  await l.lookup(["ruArtist00000000000001"]);
  await new Promise((r) => setTimeout(r, 1100));
  assert.deepEqual(l.countriesOf("ruArtist00000000000001"), ["RU"]);
  assert.match(l.health.summary(), /Lookup cache: 0 ok, 1 failed/);
});

test("urgency survives the Wikidata phase", async () => {
  const l = make({ wdDelay: 50 });
  const p = ["p1", "p2", "p3", "cur"].map((n) => n.padEnd(22, "0"));
  const cur = p[3];
  const a = l.lookup(p);
  const b = l.lookup([cur], { urgent: true });
  await Promise.all([a, b]);
  const mbCalls = l.calls.filter((u) => u.includes("musicbrainz"));
  assert.match(decodeURIComponent(mbCalls[0]), new RegExp(cur));
});

test("invalid artist ids never reach a request", async () => {
  const l = make({});
  await l.lookup(['bad"} ?x', "short"]);
  assert.equal(l.calls.length, 0);
});

test("a busy MusicBrainz is tried once more", async () => {
  const l = make({ mb: { mbArtist00000000000006: "RU" }, mbBusy: 1 });
  await l.lookup(["mbArtist00000000000006"]);
  assert.deepEqual(l.countriesOf("mbArtist00000000000006"), ["RU"]);
  assert.match(l.health.summary(), /MusicBrainz: 1 ok, 0 failed/);
});

test("MusicBrainz busy twice counts as one failure", async () => {
  const l = make({ mb: { mbArtist00000000000007: "RU" }, mbBusy: 2 });
  await l.lookup(["mbArtist00000000000007"]);
  assert.equal(l.countriesOf("mbArtist00000000000007"), undefined);
  assert.match(l.health.summary(), /MusicBrainz: 0 ok, 1 failed/);
});
