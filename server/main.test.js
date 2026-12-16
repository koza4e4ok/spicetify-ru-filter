const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { runLoop, createTokenStore, statusOf } = require("./main.js");
const { SpotifyError, AuthRevokedError } = require("./spotify.js");
const { createHealth } = require("./health.js");

test("runLoop honors Retry-After, backs off on errors and stops when the login is revoked", async () => {
  const outcomes = [
    () => 3000,
    () => {
      throw new SpotifyError(429, "rate", 7000);
    },
    () => {
      throw new Error("network");
    },
    () => {
      throw new Error("network");
    },
    () => {
      throw new AuthRevokedError("revoked");
    },
  ];
  const sleeps = [];
  const alerts = [];
  await runLoop({
    skipper: { tick: async () => outcomes.shift()() },
    bot: { alert: (kind) => alerts.push(kind) },
    health: createHealth(),
    sleep: async (ms) => sleeps.push(ms),
  });
  assert.deepEqual(sleeps, [3000, 7000, 1000, 2000]);
  assert.deepEqual(alerts, ["auth"]);
});

test("a rotated token survives restarts until a new login replaces it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ru-token-"));
  const file = path.join(dir, "refresh-token.json");
  const first = createTokenStore(file, "r0");
  assert.equal(first.get(), "r0");
  first.save("r1");
  assert.equal(first.get(), "r1");
  assert.equal(createTokenStore(file, "r0").get(), "r1");
  assert.equal(createTokenStore(file, "fresh").get(), "fresh");
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test("a failed write keeps the rotated token in memory and retries it", () => {
  let fail = true;
  const writes = [];
  const health = createHealth();
  const store = createTokenStore(
    "f",
    "r0",
    (file, data) => {
      if (fail) throw new Error("disk full");
      writes.push(data);
    },
    health,
  );
  store.save("r1");
  assert.equal(store.get(), "r1");
  assert.deepEqual(writes, []);
  assert.match(health.summary(), /Token store/);
  fail = false;
  assert.equal(store.get(), "r1");
  assert.deepEqual(writes, [{ initial: "r0", current: "r1" }]);
  store.get();
  assert.equal(writes.length, 1);
});

test("runLoop caps a huge Retry-After", async () => {
  const outcomes = [
    () => {
      throw new SpotifyError(429, "rate", 2 ** 40);
    },
    () => {
      throw new AuthRevokedError("revoked");
    },
  ];
  const sleeps = [];
  await runLoop({
    skipper: { tick: async () => outcomes.shift()() },
    bot: { alert: () => {} },
    health: createHealth(),
    sleep: async (ms) => sleeps.push(ms),
  });
  assert.deepEqual(sleeps, [6 * 60 * 60 * 1000]);
});

test("a long Retry-After is reported as a used-up quota, not as a failure", async () => {
  const outcomes = [
    () => {
      throw new SpotifyError(429, "rate", 90 * 60 * 1000);
    },
    () => {
      throw new AuthRevokedError("revoked");
    },
  ];
  const sleeps = [];
  const alerts = [];
  const health = createHealth();
  await runLoop({
    skipper: { tick: async () => outcomes.shift()() },
    bot: { alert: (kind, text) => alerts.push({ kind, text }) },
    health,
    sleep: async (ms) => sleeps.push(ms),
    now: () => new Date(2026, 11, 16, 10, 0).getTime(),
  });
  assert.deepEqual(sleeps, [90 * 60 * 1000]);
  assert.equal(alerts[0].kind, "quota");
  assert.match(alerts[0].text, /until about 11:30,/);
  assert.doesNotMatch(health.summary(), /rate/);
});

test("runLoop reports the quota wait and clears it after a good tick", async () => {
  const outcomes = [
    () => {
      throw new SpotifyError(429, "rate", 20 * 60 * 1000);
    },
    () => 1000,
    () => {
      throw new AuthRevokedError("revoked");
    },
  ];
  const quota = [];
  await runLoop({
    skipper: { tick: async () => outcomes.shift()() },
    bot: { alert: () => {} },
    health: createHealth(),
    sleep: async () => {},
    now: () => 1000,
    onQuota: (until) => quota.push(until),
  });
  assert.deepEqual(quota, [1000 + 20 * 60 * 1000, null]);
});

test("statusOf summarises skipping, quota and today's skips", () => {
  const now = Date.UTC(2026, 11, 16, 12);
  const skipper = {
    isPaused: () => false,
    stats: () => ({ day: "2026-12-16", skips: 3 }),
    lastSkip: () => ({ title: "T", artist: "A", at: now - 1 }),
  };
  assert.deepEqual(
    statusOf({ skipper, quotaUntil: now + 60000, dryRun: false, now }),
    {
      skipping: "quota",
      dryRun: false,
      quotaUntil: now + 60000,
      skipsToday: 3,
      lastSkip: { title: "T", artist: "A", at: now - 1 },
    },
  );
  const yesterday = {
    ...skipper,
    stats: () => ({ day: "2026-12-15", skips: 9 }),
  };
  const s = statusOf({
    skipper: yesterday,
    quotaUntil: now - 1,
    dryRun: true,
    now,
  });
  assert.equal(s.skipping, "on");
  assert.equal(s.quotaUntil, null);
  assert.equal(s.skipsToday, 0);
  const paused = { ...skipper, isPaused: () => true };
  assert.equal(
    statusOf({ skipper: paused, quotaUntil: null, dryRun: false, now })
      .skipping,
    "off",
  );
});
