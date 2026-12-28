const fs = require("node:fs");
const path = require("node:path");

// systemd passes secrets as files in $CREDENTIALS_DIRECTORY (LoadCredential=).
// For a local run, point RU_SKIPPER_SECRETS at a folder with the same files.
function loadConfig(env = process.env) {
  const dir = env.CREDENTIALS_DIRECTORY || env.RU_SKIPPER_SECRETS;
  if (!dir)
    throw new Error(
      "No secrets folder: run under systemd or set RU_SKIPPER_SECRETS",
    );
  const secret = (name) => {
    const value = fs.readFileSync(path.join(dir, name), "utf8").trim();
    if (!value) throw new Error(`Secret ${name} is empty`);
    return value;
  };
  const optionalSecret = (name) => {
    const file = path.join(dir, name);
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : "";
  };
  return {
    clientId: secret("spotify-client-id"),
    initialRefreshToken: secret("spotify-refresh-token"),
    botToken: secret("telegram-bot-token"),
    chatId: secret("telegram-chat-id"),
    syncToken: secret("sync-token"),
    homeToken: optionalSecret("home-token"),
    homeUrl: env.HOME_MCP_URL || "",
    stateDir: env.STATE_DIRECTORY || path.join(__dirname, "..", "state"),
    syncPort: Number(env.SYNC_PORT || 8787),
    dryRun: env.DRY_RUN === "1",
    telegramPoll: env.TELEGRAM_POLL !== "0",
  };
}

module.exports = { loadConfig };
