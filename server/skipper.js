const { evaluateTrack } = require("../ruFilter.js");

const PLAYING_MS = 3000;
const AFTER_SKIP_MS = 500;
// Spotify can keep reporting the skipped track for a moment after the skip.
const SETTLE_MS = 300;
const SETTLE_FOR_MS = 2000;
const END_MARGIN_MS = 300;
const MIN_POLL_MS = 500;
// The desktop extension skips about 1 s into a track; give it the first try.
const DESKTOP_GRACE_MS = 1500;
const DEVICES_EVERY_MS = 60000;
const PAUSED_MS = 5000;
const PAUSED_LONG_MS = 30000;
const PAUSED_FAST_FOR_MS = 600000;
const IDLE_MS = 30000;
const MAX_SKIPS = 15;
const PREFETCH = 20;

const isTrack = (item) =>
  item?.type === "track" &&
  !item.is_local &&
  typeof item.uri === "string" &&
  item.uri.startsWith("spotify:track:");

const trackFromApi = (item) => ({
  uri: item.uri,
  title: item.name,
  album: item.album?.name,
  artists: (item.artists || []).map((a) => ({ id: a.id, name: a.name })),
});

function createSkipper({
  spotify,
  lookup,
  lists,
  notify,
  home = null,
  dryRun = false,
  deadlineMs = 4500,
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = () => {},
}) {
  let lastUri = null;
  let lastState = null;
  let stateSince = 0;
  let skippedUri = null;
  let skippedAt = 0;
  let nowPlaying = null;
  let lastSkip = null;
  let paused = false;
  let streak = 0;
  let desktopOpen = false;
  let devicesCheckedAt = -Infinity;
  const stats = { day: "", skips: 0 };

  function decide(track) {
    const { blocked, allowed } = lists.sets();
    const result = evaluateTrack(track, {
      blocked,
      allowed,
      countriesOf: lookup.countriesOf,
      useText: true,
      useCountry: true,
    });
    return result.verdict === "pending" ? { verdict: "allowed" } : result;
  }

  function countSkip() {
    const day = new Date(now()).toISOString().slice(0, 10);
    if (stats.day !== day) {
      stats.day = day;
      stats.skips = 0;
    }
    stats.skips++;
  }

  function prefetch() {
    spotify
      .queue()
      .then((items) =>
        lookup.lookup(
          items
            .slice(0, PREFETCH)
            .flatMap((t) => (t.artists || []).map((a) => a.id)),
        ),
      )
      .catch(() => {});
  }

  async function refreshDevices() {
    if (!spotify.devices || now() - devicesCheckedAt < DEVICES_EVERY_MS) return;
    devicesCheckedAt = now();
    try {
      const open = (await spotify.devices()).some((d) => d.type === "Computer");
      if (open !== desktopOpen)
        log(`[skipper] desktop app ${open ? "open" : "closed"}`);
      desktopOpen = open;
    } catch {}
  }

  async function activeDevice() {
    try {
      return (await spotify.devices?.())?.find((d) => d.is_active) || null;
    } catch {
      return null;
    }
  }

  async function skipThroughHome(track) {
    if (!home) return false;
    try {
      return await home.skipSong({
        title: track.title,
        artist: track.artists[0]?.name || "",
      });
    } catch (e) {
      log(`[skipper] skipping through the Sonos failed: ${e.message}`);
      return false;
    }
  }

  // Returns true when the song was skipped another way.
  async function handleRefusedSkip(track, error) {
    // The Sonos first: the song is audible until it's skipped.
    const skipped = await skipThroughHome(track);
    const device = await activeDevice();
    const where = device
      ? ` on ${device.name}${device.is_restricted ? " (restricted)" : ""}`
      : "";
    log(
      `[skipper] Spotify refused to skip ${track.title}${where}: ${error.reason || "no reason given"}${skipped ? "; skipped on the Sonos instead" : ""}`,
    );
    if (!skipped)
      notify.alert(
        "refused",
        `Couldn't skip ${track.title} — ${track.artists.map((a) => a.name).join(", ")}${where}. Spotify's reason: ${error.reason || "none given"}.`,
      );
    return skipped;
  }

  async function pausePlayback() {
    try {
      await spotify.pause();
      return true;
    } catch (e) {
      if (e.status !== 403) throw e;
      log(
        `[skipper] Spotify refused to pause: ${e.reason || "no reason given"}`,
      );
      return false;
    }
  }

  function nextDelay(cur, polledAt) {
    const duration = cur.item?.duration_ms;
    if (typeof cur.progressMs !== "number" || !duration) return PLAYING_MS;
    const remaining = duration - cur.progressMs - (now() - polledAt);
    return Math.max(
      MIN_POLL_MS,
      Math.min(PLAYING_MS, remaining + END_MARGIN_MS),
    );
  }

  // Returns true when it skipped (or would have, in dry run).
  async function handle(cur, polledAt) {
    const item = cur.item;
    if (!isTrack(item)) return false;
    const track = trackFromApi(item);
    nowPlaying = track;
    prefetch();
    if (paused) return false;
    const ids = track.artists.map((a) => a.id).filter(Boolean);
    await Promise.race([
      lookup.lookup(ids, { urgent: true }),
      sleep(deadlineMs),
    ]);
    const result = decide(track);
    log(
      `[skipper] ${track.title} — ${track.artists.map((a) => a.name).join(", ")}: ${result.verdict}${result.reason ? ` (${result.reason})` : ""}`,
    );
    if (result.verdict !== "blocked") {
      streak = 0;
      return false;
    }

    let progressMs = cur.progressMs;
    if (desktopOpen) {
      const played = (cur.progressMs ?? 0) + (now() - polledAt);
      if (played < DESKTOP_GRACE_MS) await sleep(DESKTOP_GRACE_MS - played);
      // The desktop extension may already have moved on.
      const again = await spotify.current();
      if (!again?.playing || again.item?.uri !== track.uri) return false;
      progressMs = again.progressMs;
    } else if (typeof progressMs === "number") {
      progressMs += now() - polledAt;
    }

    if (streak >= MAX_SKIPS) {
      streak = 0;
      const stopped = dryRun || (await pausePlayback());
      notify.alert(
        "loop",
        dryRun
          ? "Too many Russian tracks in a row. Outside dry run I would pause playback."
          : stopped
            ? "Too many Russian tracks in a row, so I paused playback."
            : "Too many Russian tracks in a row. Spotify wouldn't let me pause, so I let this one play.",
      );
      return false;
    }
    if (!dryRun) {
      try {
        await spotify.next();
      } catch (e) {
        if (e.status !== 403) throw e;
        if (!(await handleRefusedSkip(track, e))) return false;
      }
      skippedUri = track.uri;
      skippedAt = now();
    }
    streak++;
    if (typeof progressMs === "number")
      log(
        `[skipper] ${dryRun ? "would skip" : "skipped"} ${(progressMs / 1000).toFixed(1)} s in`,
      );
    const artist =
      track.artists.find((a) => a.name === result.artist) || track.artists[0];
    countSkip();
    lastSkip = { title: track.title, artist: artist?.name || "", at: now() };
    notify.skipped({ track, result, artist, dryRun });
    return true;
  }

  return {
    async tick() {
      const polledAt = now();
      const cur = await spotify.current();
      const state = !cur
        ? "no active device"
        : !cur.playing
          ? "paused"
          : cur.item
            ? "playing"
            : "playing without track info (ad?)";
      if (state !== lastState) {
        log(`[skipper] ${state}`);
        stateSince = now();
      }
      lastState = state;
      if (!cur) return IDLE_MS;
      if (!cur.playing)
        return now() - stateSince < PAUSED_FAST_FOR_MS
          ? PAUSED_MS
          : PAUSED_LONG_MS;
      refreshDevices();
      if (!cur.item) return PLAYING_MS;
      if (cur.item.uri === skippedUri && now() - skippedAt < SETTLE_FOR_MS)
        return SETTLE_MS;
      if (cur.item.uri !== lastUri) {
        lastUri = cur.item.uri;
        try {
          if (await handle(cur, polledAt)) return AFTER_SKIP_MS;
        } catch (e) {
          lastUri = null;
          throw e;
        }
      }
      return nextDelay(cur, polledAt);
    },
    recheck() {
      lastUri = null;
    },
    nowPlaying: () => nowPlaying,
    setPaused(value) {
      paused = value;
      streak = 0;
    },
    isPaused: () => paused,
    stats: () => ({ ...stats }),
    lastSkip: () => (lastSkip ? { ...lastSkip } : null),
  };
}

module.exports = { createSkipper, trackFromApi };
