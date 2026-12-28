const API = "https://api.spotify.com/v1";
const TIMEOUT_MS = 10000;

class SpotifyError extends Error {
  constructor(status, message, retryAfterMs = 0, reason = "") {
    super(message);
    this.status = status;
    this.reason = reason;
    this.retryAfterMs = retryAfterMs;
  }
}

class AuthRevokedError extends Error {}

function retryAfterMs(res) {
  const s = Number(res.headers.get("retry-after"));
  return (s > 0 ? s : 5) * 1000;
}

function createSpotify({
  fetch,
  clientId,
  getRefreshToken,
  saveRefreshToken,
  now = Date.now,
}) {
  let accessToken = null;
  let expiresAt = 0;
  let refreshing = null;

  function refresh() {
    refreshing ??= doRefresh().finally(() => (refreshing = null));
    return refreshing;
  }

  async function doRefresh() {
    const res = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: getRefreshToken(),
        client_id: clientId,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const body = await res.json().catch(() => ({}));
    if (body.error === "invalid_grant")
      throw new AuthRevokedError(
        "Spotify login was revoked. Run server/auth.js again",
      );
    if (!res.ok)
      throw new SpotifyError(
        res.status,
        `token refresh ${res.status} ${body.error || ""}`.trim(),
        res.status === 429 ? retryAfterMs(res) : 0,
      );
    accessToken = body.access_token;
    expiresAt = now() + ((body.expires_in || 3600) - 60) * 1000;
    if (body.refresh_token) {
      try {
        saveRefreshToken(body.refresh_token);
      } catch (e) {
        console.error(
          "[ru-skipper] saving the refresh token failed:",
          e.message,
        );
      }
    }
  }

  async function request(method, path, retried = false) {
    if (!accessToken || now() >= expiresAt) await refresh();
    const res = await fetch(API + path, {
      method,
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (res.status === 401 && !retried) {
      await res.body?.cancel();
      accessToken = null;
      return request(method, path, true);
    }
    if (res.status === 429) {
      await res.body?.cancel();
      throw new SpotifyError(429, "Spotify rate limit", retryAfterMs(res));
    }
    if (res.status === 204) return null;
    if (!res.ok) {
      const { error } = (await res.json().catch(() => null)) || {};
      throw new SpotifyError(
        res.status,
        `Spotify ${method} ${path.split("?")[0]} ${res.status}`,
        0,
        [error?.message, error?.reason].filter(Boolean).join(", "),
      );
    }
    if (!(res.headers.get("content-type") || "").includes("json")) {
      await res.body?.cancel();
      return null;
    }
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }

  return {
    async current() {
      const body = await request("GET", "/me/player/currently-playing");
      return body
        ? {
            playing: !!body.is_playing,
            item: body.item || null,
            progressMs: body.progress_ms ?? null,
          }
        : null;
    },
    async devices() {
      return (await request("GET", "/me/player/devices"))?.devices || [];
    },
    async queue() {
      return (await request("GET", "/me/player/queue"))?.queue || [];
    },
    track: (id) => request("GET", `/tracks/${id}`),
    artist: (id) => request("GET", `/artists/${id}`),
    next: () => request("POST", "/me/player/next"),
    pause: () => request("PUT", "/me/player/pause"),
  };
}

module.exports = { createSpotify, SpotifyError, AuthRevokedError };
