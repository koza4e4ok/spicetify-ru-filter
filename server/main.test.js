const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { runLoop, createTokenStore } = require("./main.js");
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
