// Per-source success/failure counters for /status and the "failing for 30 minutes" alert.
function createHealth(now = Date.now) {
  const sources = {};
  return {
    record(source, error) {
      const s = (sources[source] ||= {
        ok: 0,
        failed: 0,
        lastError: "",
        failingSince: null,
        lastFailedAt: null,
      });
      if (error) {
        s.failed++;
        s.lastError = String(error?.message || error).slice(0, 160);
        s.failingSince ??= now();
        s.lastFailedAt = now();
      } else {
        s.ok++;
        s.failingSince = null;
      }
    },
    // Failing means failures that keep coming over the whole spell, with no success in between:
    // one failure followed by quiet (lookups are sparse) is not an outage.
    failingLongerThan(ms) {
      return Object.entries(sources)
        .filter(
          ([, s]) =>
            s.failingSince !== null &&
            s.lastFailedAt - s.failingSince >= ms &&
            now() - s.lastFailedAt < ms,
        )
        .map(([name]) => name);
    },
    summary() {
      return (
        Object.entries(sources)
          .map(
            ([name, s]) =>
              `${name}: ${s.ok} ok, ${s.failed} failed${s.lastError ? ` (last error: ${s.lastError})` : ""}`,
          )
          .join("\n") || "No requests yet"
      );
    },
  };
}

module.exports = { createHealth };
