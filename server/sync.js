const http = require("node:http");
const crypto = require("node:crypto");

const SPOTIFY_ORIGIN = "https://xpui.app.spotify.com";
const MAX_BODY = 1024 * 1024;
const DRAIN_MAX = 8 * MAX_BODY;

function createSyncServer({
  lists,
  token,
  onChange,
  status,
  log = console.error,
}) {
  if (typeof token !== "string" || !token)
    throw new Error("createSyncServer needs a sync token");
  const expected = Buffer.from(`Bearer ${token}`);
  const authorized = (req) => {
    const got = Buffer.from(req.headers.authorization || "");
    return (
      got.length === expected.length && crypto.timingSafeEqual(got, expected)
    );
  };

  return http.createServer((req, res) => {
    try {
      handle(req, res);
    } catch (e) {
      log("sync:", e);
      if (!res.headersSent) res.writeHead(500).end();
    }
  });

  function handle(req, res) {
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

    let pathname;
    try {
      ({ pathname } = new URL(req.url, "http://localhost"));
    } catch {
      return reply(400, { error: "bad request" });
    }
    if (req.method === "OPTIONS") {
      if (
        cors["Access-Control-Allow-Origin"] &&
        req.headers["access-control-request-private-network"] === "true"
      )
        cors["Access-Control-Allow-Private-Network"] = "true";
      return reply(204);
    }
    if (pathname === "/status") {
      if (!authorized(req)) return reply(401, { error: "unauthorized" });
      if (req.method !== "GET")
        return reply(405, { error: "method not allowed" });
      return reply(200, status ? status() : {});
    }
    if (pathname !== "/lists") return reply(404, { error: "not found" });
    if (!authorized(req)) return reply(401, { error: "unauthorized" });
    if (req.method === "GET") return reply(200, lists.all());
    if (req.method !== "POST")
      return reply(405, { error: "method not allowed" });

    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > DRAIN_MAX) req.destroy();
      else if (size <= MAX_BODY) chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > MAX_BODY) return reply(413, { error: "too large" });
      let incoming;
      try {
        incoming = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        return reply(400, { error: "invalid JSON" });
      }
      try {
        if (lists.merge(incoming)) onChange?.();
      } catch (e) {
        log("sync: saving lists failed:", e);
        return reply(500, { error: "could not save lists" });
      }
      reply(200, lists.all());
    });
  }
}

module.exports = { createSyncServer, SPOTIFY_ORIGIN };
