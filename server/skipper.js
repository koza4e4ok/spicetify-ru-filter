const { evaluateTrack } = require("../ruFilter.js");

const PLAYING_MS = 3000;
const PAUSED_MS = 15000;
const IDLE_MS = 60000;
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
  dryRun = false,
  deadlineMs = 4500,
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = () => {},
}) {
  let lastUri = null;
  let lastState = null;
  let nowPlaying = null;
  let paused = false;
  let streak = 0;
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

  async function handle(item) {
    if (!isTrack(item)) return;
    const track = trackFromApi(item);
    nowPlaying = track;
    prefetch();
    if (paused) return;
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
      return;
    }

    // The desktop extension (or the user) may already have moved on.
    const again = await spotify.current();
    if (!again?.playing || again.item?.uri !== track.uri) return;

    if (streak >= MAX_SKIPS) {
      streak = 0;
      if (!dryRun) await spotify.pause();
      notify.alert(
        "loop",
        dryRun
          ? "Too many Russian tracks in a row. Outside dry run I would pause playback."
          : "Too many Russian tracks in a row, so I paused playback.",
      );
      return;
    }
    streak++;
    if (!dryRun) await spotify.next();
    countSkip();
    const artist =
      track.artists.find((a) => a.name === result.artist) || track.artists[0];
    notify.skipped({ track, result, artist, dryRun });
  }

  return {
    async tick() {
      const cur = await spotify.current();
      const state = !cur
        ? "no active device"
        : !cur.playing
          ? "paused"
          : cur.item
            ? "playing"
            : "playing without track info (ad?)";
      if (state !== lastState) log(`[skipper] ${state}`);
      lastState = state;
      if (!cur) return IDLE_MS;
      if (!cur.playing) return PAUSED_MS;
      if (!cur.item) return PLAYING_MS;
      if (cur.item.uri !== lastUri) {
        lastUri = cur.item.uri;
        try {
          await handle(cur.item);
        } catch (e) {
          lastUri = null;
          throw e;
        }
      }
      return PLAYING_MS;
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
  };
}

module.exports = { createSkipper, trackFromApi };
