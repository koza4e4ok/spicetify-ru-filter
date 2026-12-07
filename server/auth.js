// One-time Spotify login, run on a computer with a browser:
//   node server/auth.js <spotify client id> | <command that stores the token>
// The refresh token goes to stdout; the login link and messages go to stderr.
const http = require("node:http");
const crypto = require("node:crypto");

const REDIRECT = "http://127.0.0.1:8888/callback";
const SCOPES =
  "user-read-currently-playing user-read-playback-state user-modify-playback-state";

const clientId = process.argv[2];
if (!clientId) {
  console.error("Usage: node server/auth.js <spotify client id>");
  process.exit(1);
}
const verifier = crypto.randomBytes(48).toString("base64url");
const challenge = crypto
  .createHash("sha256")
  .update(verifier)
  .digest("base64url");
const state = crypto.randomBytes(16).toString("hex");
const authorizeUrl = `https://accounts.spotify.com/authorize?${new URLSearchParams(
  {
    client_id: clientId,
    response_type: "code",
    redirect_uri: REDIRECT,
    scope: SCOPES,
    code_challenge_method: "S256",
    code_challenge: challenge,
    state,
  },
)}`;

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, REDIRECT);
  if (url.pathname !== "/callback") return res.writeHead(404).end();
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  const code = url.searchParams.get("code");
  if (url.searchParams.get("state") !== state || !code) {
    res.end("Login failed. See the terminal.");
    console.error(
      "Login failed:",
      url.searchParams.get("error") || "state mismatch",
    );
    return;
  }
  let body;
  try {
    const tokenRes = await fetch("https://accounts.spotify.com/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: clientId,
        code_verifier: verifier,
      }),
    });
    body = await tokenRes.json();
  } catch (e) {
    body = { error: e.message };
  }
  if (!body.refresh_token) {
    res.end("Token exchange failed. See the terminal.");
    console.error("Token exchange failed:", body.error, body.error_description);
    process.exit(1);
  }
  res.end("Done. You can close this tab.");
  process.stdout.write(`${body.refresh_token}\n`);
  console.error("Refresh token written.");
  server.close();
});

server.listen(8888, "127.0.0.1", () =>
  console.error(`Open this link to log in to Spotify:\n${authorizeUrl}`),
);
