const fs = require("node:fs");
const path = require("node:path");
const { loadConfig } = require("./config.js");
const { createHealth } = require("./health.js");
const { createListStore } = require("./lists.js");
const { createLookup } = require("./lookup.js");
const { createSpotify, AuthRevokedError } = require("./spotify.js");
const { createHome } = require("./home.js");
const { createSkipper } = require("./skipper.js");
const { createTelegram } = require("./telegram.js");
const { createBot } = require("./bot.js");
const { createSyncServer } = require("./sync.js");
const { readJson, writeJsonAtomic } = require("./files.js");

const MAX_DELAY_MS = 6 * 60 * 60 * 1000;
const FAILING_ALERT_MS = 30 * 60 * 1000;
// A Retry-After this long means the developer account's quota is used up, not a short burst limit.
const QUOTA_WAIT_MS = 10 * 60 * 1000;
const realSleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A rotated token is used only while the configured initial token is
// unchanged, so a fresh login from auth.js replaces a revoked rotation.
function createTokenStore(
  file,
  initial,
  write = writeJsonAtomic,
  health = null,
) {
  const saved = readJson(file, null);
  let current =
    saved?.initial === initial && saved.current ? saved.current : initial;
  let dirty = false;
  const persist = () => {
    try {
      write(file, { initial, current });
      dirty = false;
      health?.record("Token store");
    } catch (e) {
      dirty = true;
      health?.record("Token store", e);
      console.error("[ru-skipper] saving the refresh token failed:", e.message);
    }
  };
  return {
    get() {
      if (dirty) persist();
      return current;
    },
    save(token) {
      current = token;
      persist();
    },
  };
}

function clockTime(at, now) {
  const time = new Date(at).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });
  return new Date(at).toDateString() === new Date(now).toDateString()
    ? time
    : `${time} tomorrow`;
}

function statusOf({ skipper, quotaUntil, dryRun, now }) {
  const quota = quotaUntil && quotaUntil > now ? quotaUntil : null;
  const stats = skipper.stats();
  const today = new Date(now).toISOString().slice(0, 10);
  return {
    skipping: quota ? "quota" : skipper.isPaused() ? "off" : "on",
    dryRun,
    quotaUntil: quota,
    skipsToday: stats.day === today ? stats.skips : 0,
    lastSkip: skipper.lastSkip(),
  };
}

async function runLoop({
  skipper,
  bot,
  health,
  sleep = realSleep,
  now = Date.now,
  onQuota = () => {},
}) {
  let failures = 0;
  for (;;) {
    let delay;
    try {
      delay = await skipper.tick();
      health.record("Spotify");
      failures = 0;
      onQuota(null);
    } catch (e) {
      if (e.retryAfterMs >= QUOTA_WAIT_MS) {
        delay = Math.min(MAX_DELAY_MS, e.retryAfterMs);
        console.error(
          `[ru-skipper] Spotify quota used up, waiting ${Math.round(delay / 1000)} s`,
        );
        bot.alert(
          "quota",
          `Spotify quota used up, so skipping is off until about ${clockTime(now() + delay, now())}, when I'll try again.`,
        );
        onQuota(now() + delay);
        await sleep(delay);
        continue;
      }
      health.record("Spotify", e);
      if (e instanceof AuthRevokedError) {
        bot.alert("auth", `${e.message}, then restart ru-skipper.`);
        console.error("[ru-skipper]", e.message);
        return;
      }
      delay = Math.min(
        MAX_DELAY_MS,
        e.retryAfterMs || Math.min(60000, 1000 * 2 ** failures++),
      );
      if (e.retryAfterMs)
        console.error(
          `[ru-skipper] Spotify rate limit, waiting ${Math.round(delay / 1000)} s`,
        );
      else console.error("[ru-skipper] Spotify:", e.message);
    }
    await sleep(delay);
  }
}

async function main() {
  const config = loadConfig();
  fs.mkdirSync(config.stateDir, { recursive: true, mode: 0o700 });
  const health = createHealth();
  const tokens = createTokenStore(
    path.join(config.stateDir, "refresh-token.json"),
    config.initialRefreshToken,
    writeJsonAtomic,
    health,
  );
  const lists = createListStore(path.join(config.stateDir, "lists.json"));
  const lookup = createLookup({
    fetch,
    cacheFile: path.join(config.stateDir, "lookup-cache.json"),
    health,
    log: (line) => console.error(line),
  });
  const spotify = createSpotify({
    fetch,
    clientId: config.clientId,
    getRefreshToken: tokens.get,
    saveRefreshToken: tokens.save,
  });
  const telegram = createTelegram({
    fetch,
    token: config.botToken,
    chatId: config.chatId,
  });
  let bot = null;
  const home =
    config.homeUrl && config.homeToken
      ? createHome({ fetch, url: config.homeUrl, token: config.homeToken })
      : null;
  const skipper = createSkipper({
    spotify,
    home,
    lookup,
    lists,
    dryRun: config.dryRun,
    log: (line) => console.log(line),
    notify: {
      skipped: (x) => bot.skipped(x),
      alert: (kind, text) => bot.alert(kind, text),
    },
  });
  bot = createBot({
    telegram,
    lists,
    skipper,
    spotify,
    health,
    buttons: config.telegramPoll,
  });

  let quotaUntil = null;
  createSyncServer({
    lists,
    token: config.syncToken,
    onChange: () => skipper.recheck(),
    status: () =>
      statusOf({ skipper, quotaUntil, dryRun: config.dryRun, now: Date.now() }),
  })
    .on("error", (e) => {
      console.error("[sync] can't listen:", e.message);
      process.exit(1);
    })
    .listen(config.syncPort, "127.0.0.1");
  // TELEGRAM_POLL=0: another process polls this bot, so only send.
  if (config.telegramPoll) telegram.poll((u) => bot.handle(u));
  setInterval(() => {
    const failing = health.failingLongerThan(FAILING_ALERT_MS);
    if (failing.length)
      bot.alert(
        "failing",
        `Failing for over 30 minutes: ${failing.join(", ")}`,
      );
  }, 60 * 1000);

  const mode =
    (config.dryRun ? " in dry-run mode (reporting, not skipping)" : "") +
    (config.telegramPoll ? "" : ", without Telegram commands");
  console.log(`[ru-skipper] started${mode}`);
  telegram
    .send(`Russian filter skipper started${mode}.`)
    .catch((e) => console.error("[telegram]", e.message));
  for (const signal of ["SIGTERM", "SIGINT"])
    process.on(signal, () => {
      try {
        lookup.flush();
      } catch (e) {
        console.error("[ru-skipper]", e.message);
      }
      process.exit(0);
    });
  await runLoop({ skipper, bot, health, onQuota: (u) => (quotaUntil = u) });
}

if (require.main === module) {
  main().catch((e) => {
    console.error("[ru-skipper] fatal:", e.message);
    process.exit(1);
  });
}

module.exports = { runLoop, createTokenStore, statusOf };
