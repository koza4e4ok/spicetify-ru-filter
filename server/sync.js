const http = require("node:http");
const crypto = require("node:crypto");

const SPOTIFY_ORIGIN = "https://xpui.app.spotify.com";
const MAX_BODY = 1024 * 1024;

function createSyncServer({ lists, token, onChange }) {
  const expected = Buffer.from(`Bearer ${token}`);
  const authorized = (req) => {
    const got = Buffer.from(req.headers.authorization || "");
    return (
      got.length === expected.length && crypto.timingSafeEqual(got, expected)
    );
  };

  return http.createServer((req, res) => {
    const cors =
      req.headers.origin === SPOTIFY_ORIGIN
        ? {
            "Access-Control-Allow-Origin": SPOTIFY_ORIGIN,
            "Access-Control-Allow-Headers": "Authorization, Content-Type",
            "Access-Control-Allow-Methods": "GET, POST",
            Vary: "Origin",
          }
        : { Vary: "Origin" };
    const reply = (status, body) => {
      if (res.headersSent) return;
      res.writeHead(status, {
        ...cors,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };

    const { pathname } = new URL(req.url, "http://localhost");
    if (req.method === "OPTIONS") return reply(204);
    if (pathname !== "/lists") return reply(404, { error: "not found" });
    if (!authorized(req)) return reply(401, { error: "unauthorized" });
    if (req.method === "GET") return reply(200, lists.all());
    if (req.method !== "POST")
      return reply(405, { error: "method not allowed" });

    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reply(413, { error: "too large" });
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on("end", () => {
      let incoming;
      try {
        incoming = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return reply(400, { error: "invalid JSON" });
      }
      if (lists.merge(incoming)) onChange?.();
      reply(200, lists.all());
    });
  });
}

module.exports = { createSyncServer, SPOTIFY_ORIGIN };
