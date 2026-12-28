const TIMEOUT_MS = 10000;

// Skips through home-mcp, for a Sonos that ignores Spotify's Web API.
function createHome({ fetch, url, token }) {
  return {
    // True only if the Sonos was playing this song and skipped it.
    async skipSong({ title, artist }) {
      const res = await fetch(`${url.replace(/\/+$/, "")}/sonos/skip-song`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ title, artist }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (!res.ok) {
        await res.body?.cancel();
        throw new Error(`home-mcp ${res.status}`);
      }
      return (await res.json()).skipped === true;
    },
  };
}

module.exports = { createHome };
