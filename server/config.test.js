const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { loadConfig } = require("./config.js");

function secrets() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ru-config-"));
  for (const name of [
    "spotify-client-id",
    "spotify-refresh-token",
    "telegram-bot-token",
    "telegram-chat-id",
    "sync-token",
  ])
    fs.writeFileSync(path.join(dir, name), `${name}-value\n`);
  return dir;
}

test("Telegram polling is on unless TELEGRAM_POLL=0", () => {
  const dir = secrets();
  assert.equal(loadConfig({ RU_SKIPPER_SECRETS: dir }).telegramPoll, true);
  assert.equal(
    loadConfig({ RU_SKIPPER_SECRETS: dir, TELEGRAM_POLL: "0" }).telegramPoll,
    false,
  );
});

test("the home-mcp token is optional", () => {
  const dir = secrets();
  assert.equal(loadConfig({ RU_SKIPPER_SECRETS: dir }).homeToken, "");
  fs.writeFileSync(path.join(dir, "home-token"), "h\n");
  assert.equal(loadConfig({ RU_SKIPPER_SECRETS: dir }).homeToken, "h");
});

test("an empty secret is refused", () => {
  const dir = secrets();
  fs.writeFileSync(path.join(dir, "sync-token"), "\n");
  assert.throws(() => loadConfig({ RU_SKIPPER_SECRETS: dir }), /sync-token/);
});
