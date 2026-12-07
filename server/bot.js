const { parseCommand, parseSpotifyRef } = require("./telegram.js");

const HOUR = 60 * 60 * 1000;
const CHUNK = 4000;
const ARTIST_ID = /^[A-Za-z0-9]{22}$/;
const STATE_BY_CMD = { block: "blocked", allow: "allowed", reset: "auto" };
const STATE_BY_BUTTON = { block: "blocked", allow: "allowed" };
const CONFIRM = {
  blocked: (n) => `Blocked ${n}.`,
  allowed: (n) => `${n} will never be filtered.`,
  auto: (n) => `${n} is back to automatic detection.`,
};
const HELP = [
  "/block: block the artist playing now",
  "/block <link>: block a song's or artist's artist",
  "/allow <link>: never filter this artist",
  "/reset <link>: back to automatic detection",
  "/lists: blocked and allowed artists",
  "/status: last track and how lookups are doing",
  "/pause, /resume: turn skipping off or on",
  "Or just send me a Spotify link.",
].join("\n");

class UserError extends Error {}

function chunkLines(text) {
  const chunks = [];
  let current = "";
  for (const line of text.split("\n")) {
    if (current && current.length + 1 + line.length > CHUNK) {
      chunks.push(current);
      current = line;
    } else {
      current = current ? `${current}\n${line}` : line;
    }
  }
  chunks.push(current);
  return chunks;
}

function createBot({
  telegram,
  lists,
  skipper,
  spotify,
  health,
  now = Date.now,
  log = console.error,
  buttons = true,
}) {
  const names = new Map();
  const lastAlert = new Map();
  const send = (text, buttons) =>
    telegram.send(text, buttons).catch((e) => log("[bot]", e.message));

  async function artistOf(ref) {
    if (ref.type === "artist") {
      const known = lists.get(ref.id)?.name || names.get(ref.id);
      return {
        id: ref.id,
        name: known || (await spotify.artist(ref.id))?.name || ref.id,
      };
    }
    const a = (await spotify.track(ref.id))?.artists?.[0];
    if (!a) throw new UserError("I couldn't read that song's artist.");
    return { id: a.id, name: a.name };
  }

  async function target(arg) {
    if (!arg) {
      const a = skipper.nowPlaying()?.artists?.[0];
      if (!a?.id)
        throw new UserError("Nothing is playing. Send a Spotify link instead.");
      return a;
    }
    const ref = parseSpotifyRef(arg);
    if (!ref) throw new UserError("That isn't a Spotify song or artist link.");
    return artistOf(ref);
  }

  function apply(artist, state) {
    try {
      lists.set(artist.id, state, artist.name);
      skipper.recheck();
    } catch (e) {
      log("[bot]", e);
      throw new UserError("Couldn't save the list. Check the server log.");
    }
    return CONFIRM[state](artist.name);
  }

  function listsText() {
    const of = (state) =>
      Object.entries(lists.all())
        .filter(([, e]) => e.state === state)
        .map(([id, e]) => e.name || id);
    const b = of("blocked");
    const a = of("allowed");
    const section = (title, names) =>
      [
        `${title} (${names.length}):`,
        ...(names.length ? names : ["none"]),
      ].join("\n");
    return `${section("Blocked", b)}\n\n${section("Always allowed", a)}`;
  }

  function statusText() {
    const t = skipper.nowPlaying();
    const s = skipper.stats();
    const today = new Date(now()).toISOString().slice(0, 10);
    return [
      `Skipping: ${skipper.isPaused() ? "off" : "on"}`,
      `Last track: ${t ? `${t.title} — ${t.artists.map((a) => a.name).join(", ")}` : "none yet"}`,
      `Skipped today: ${s.day === today ? s.skips : 0}`,
      "",
      health.summary(),
    ].join("\n");
  }

  async function onMessage(text) {
    const command = parseCommand(text);
    if (!command) {
      const ref = parseSpotifyRef(text);
      if (!ref) return telegram.send(HELP);
      const artist = await artistOf(ref);
      names.set(artist.id, artist.name);
      return telegram.send(artist.name, [
        ["Block artist", `block:${artist.id}`],
        ["Allow artist", `allow:${artist.id}`],
      ]);
    }
    const { cmd, arg } = command;
    if (STATE_BY_CMD[cmd])
      return telegram.send(apply(await target(arg), STATE_BY_CMD[cmd]));
    if (cmd === "lists") {
      for (const chunk of chunkLines(listsText())) await telegram.send(chunk);
      return;
    }
    if (cmd === "status") return telegram.send(statusText());
    if (cmd === "pause") {
      skipper.setPaused(true);
      return telegram.send("Skipping is off. Send /resume to turn it back on.");
    }
    if (cmd === "resume") {
      skipper.setPaused(false);
      skipper.recheck();
      return telegram.send("Skipping is on.");
    }
    return telegram.send(HELP);
  }

  async function onCallback(q) {
    const [action, id] = String(q.data || "").split(":");
    const state = STATE_BY_BUTTON[action];
    const answer = (text) => telegram.answer(q.id, text).catch(() => {});
    if (!state || !ARTIST_ID.test(id)) return answer("Unknown button");
    await answer("Done");
    const name =
      names.get(id) ||
      lists.get(id)?.name ||
      (await spotify.artist(id).catch(() => null))?.name ||
      id;
    const text = apply({ id, name }, state);
    if (q.message?.message_id)
      await telegram.edit(q.message.message_id, `${q.message.text}\n\n${text}`);
  }

  return {
    async handle(update) {
      try {
        if (update.callback_query) await onCallback(update.callback_query);
        else if (update.message?.text) await onMessage(update.message.text);
      } catch (e) {
        if (e instanceof UserError) await send(e.message);
        else {
          log("[bot]", e);
          await send("Something went wrong. Check the server log.");
        }
      }
    },
    skipped({ track, result, artist, dryRun }) {
      try {
        const target = artist?.id ? artist : track.artists?.[0];
        const who =
          result.artist || (track.artists || []).map((a) => a.name).join(", ");
        if (target?.id) names.set(target.id, target.name);
        send(
          `${dryRun ? "Would skip" : "Skipped"} ${track.title} — ${who} (${result.reason})`,
          buttons && target?.id ? [["Allow artist", `allow:${target.id}`]] : [],
        );
      } catch (e) {
        log("[bot]", e.message);
      }
    },
    alert(kind, text) {
      const last = lastAlert.get(kind);
      if (last !== undefined && now() - last < HOUR) return;
      lastAlert.set(kind, now());
      telegram.send(`⚠️ ${text}`).catch((e) => {
        lastAlert.delete(kind);
        log("[bot]", e.message);
      });
    },
  };
}

module.exports = { createBot };
