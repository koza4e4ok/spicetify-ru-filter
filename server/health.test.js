const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHealth } = require("./health.js");

test("a repeated failure keeps the original failing-since time", () => {
  let now = 0;
  const health = createHealth(() => now);
  health.record("Wikidata", new Error("timeout"));
  now = 10;
  health.record("Wikidata", new Error("timeout"));
  now = 100;
  health.record("Wikidata", new Error("timeout"));
  assert.deepEqual(health.failingLongerThan(100), ["Wikidata"]);
});

test("one failure followed by quiet is not an outage", () => {
  let now = 0;
  const health = createHealth(() => now);
  health.record("MusicBrainz", new Error("musicbrainz.org 503"));
  now = 5000;
  assert.deepEqual(health.failingLongerThan(100), []);
});

test("an outage stops being reported once failures stop coming", () => {
  let now = 0;
  const health = createHealth(() => now);
  health.record("MusicBrainz", new Error("busy"));
  now = 150;
  health.record("MusicBrainz", new Error("busy"));
  assert.deepEqual(health.failingLongerThan(100), ["MusicBrainz"]);
  now = 250;
  assert.deepEqual(health.failingLongerThan(100), []);
});

test("a success clears the failing state", () => {
  let now = 0;
  const health = createHealth(() => now);
  health.record("Wikidata", new Error("timeout"));
  now = 200;
  health.record("Wikidata");
  assert.deepEqual(health.failingLongerThan(100), []);
});

test("failing for exactly the threshold counts", () => {
  let now = 0;
  const health = createHealth(() => now);
  health.record("Wikidata", new Error("timeout"));
  now = 100;
  health.record("Wikidata", new Error("timeout"));
  assert.deepEqual(health.failingLongerThan(100), ["Wikidata"]);
});

test("summary lists counts and the last error", () => {
  const health = createHealth(() => 0);
  health.record("Wikidata");
  health.record("Wikidata", new Error("timeout"));
  health.record("Wikidata", new Error("503 from upstream"));
  assert.equal(
    health.summary(),
    "Wikidata: 1 ok, 2 failed (last error: 503 from upstream)",
  );
});

test("summary reports no requests when empty", () => {
  assert.equal(createHealth().summary(), "No requests yet");
});
