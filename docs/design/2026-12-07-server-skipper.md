# Server-side skipper: design

Status: approved 2026-12-07

## Goal

Skip Russian songs on every device on the account (phone, car, smart speakers, web player), not only in the Spicetify desktop app. Spotify's mobile apps can't run extensions, so a small always-on service watches playback through the Spotify Web API and skips from the server.

## Constraints

- **Premium only.** The Web API's skip endpoint works only for Premium accounts. Since February 2026, a development-mode app also stops working whenever its owner's Premium lapses.
- **No genre tags.** Development-mode apps no longer receive artist genres, and the batch `GET /artists` endpoint is gone. The server decides with the block/allow lists, Wikidata, MusicBrainz and the text rules. Artists that only genre tags catch, such as Latin-named Russian artists unknown to the open databases, are skipped only once they're on the block list. List sync puts them there automatically when the desktop extension blocks them.
- **Small host.** The target is a 2 GB droplet that already runs other services. The service must stay under 96 MB.
- **Polling delay.** The Web API has no playback events, so the service polls. Expect 1–4 seconds of a Russian track before the skip.
- **Public repo.** The code lives in this public repository. Secrets, host names and chat IDs stay on the server.

## Architecture

One Node.js (24+) process, with no dependencies beyond Node's standard library. It lives in `server/` and loads the extension's detection rules (`RuFilterCore`: `evaluateTrack`, `textVerdict`, `idFromUri`) from `../ruFilter.js`, so the desktop and the server always decide the same way.

| Unit                 | Responsibility                                                                                                                                                                                                                                           | Depends on         |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------ |
| `server/spotify.js`  | PKCE token refresh (saves rotated refresh tokens), `GET /me/player/currently-playing`, `GET /me/player/queue`, `POST /me/player/next`, `PUT /me/player/pause`. Honors `Retry-After` on 429.                                                              | `fetch`            |
| `server/lookup.js`   | Artist country from Wikidata (batched SPARQL by Spotify ID, property P1902), falling back to MusicBrainz (1 request/s). File cache with the extension's TTLs: 180 days found, 30 days not found, 5-minute retry after failure. 4-second request timeout. | `fetch`, state dir |
| `server/lists.js`    | Block/allow lists as `{ [artistId]: { state: "blocked" \| "allowed" \| "auto", name, t } }`. `merge(a, b)` keeps the newer `t` per artist. Saved atomically (write a temp file, then rename).                                                            | state dir          |
| `server/telegram.js` | Long-polls `getUpdates` and sends messages and inline buttons. Ignores every chat except the configured owner chat.                                                                                                                                      | `fetch`            |
| `server/sync.js`     | HTTP server on `127.0.0.1` for list sync.                                                                                                                                                                                                                | `lists.js`         |
| `server/main.js`     | Wires the units together and runs the polling loop and skip decisions.                                                                                                                                                                                   | all of the above   |
| `server/auth.js`     | One-time PKCE login, run on a computer with a browser. Prints the refresh token.                                                                                                                                                                         | `http`, `crypto`   |

## Playback loop

1. Poll `currently-playing` every 3 s while playing, every 15 s while paused, and every 60 s when no device is active (HTTP 204).
2. On a new track (a different item ID), skip the decision for episodes, local files and ads. For music, build the track the way the extension does (`{ uri, name, album, artists: [{ id, name }] }`).
3. Look up the artists, then decide with `evaluateTrack` and the server's lists. Like the extension, wait until every source has answered, or 4.5 s at most, then decide with whatever is known.
4. **Double-skip guard:** before `POST /next`, poll `currently-playing` again. Skip only if the same item is still playing. Otherwise the desktop extension, or the user, has already moved on.
5. **Loop guard:** after 15 skips within 20 seconds, pause playback and alert on Telegram.
6. After each track change, read `/me/player/queue` and look up the next tracks' artists ahead of time, so most decisions are instant.

Expected load: about 20–25 Web API requests a minute while playing.

## Telegram

The service uses an existing bot that no other process polls, and answers only the owner's chat.

- **Skip message:** `Skipped <title> — <artist> (<reason>)` with an **Allow artist** button. Tapping it sets the artist to `allowed` and edits the message to confirm.
- **Commands:**
  - `/block` with no argument blocks the primary artist of the track playing now;
  - `/block <link>`, `/allow <link>` and `/reset <link>` accept an `open.spotify.com` track or artist link, or a `spotify:` URI;
  - `/lists` shows the blocked and allowed artists;
  - `/status` shows the current track, today's skips and the health of each source;
  - `/pause` and `/resume` turn skipping off or on, while lookups continue.
- **Shared links:** a Spotify link sent without a command gets a reply with **Block artist** / **Allow artist** buttons.
- **Alerts:** the service warns about a revoked Spotify login (`invalid_grant`), a lookup source failing for more than 30 minutes, and the loop guard firing. Each alert type is sent at most once an hour.

## List sync

### Server

- `sync.js` listens on `127.0.0.1:8787`. Tailscale Serve exposes it as HTTPS on port 8443, inside the tailnet only.
- Every request needs `Authorization: Bearer <sync token>`.
- CORS allows only the Spotify desktop origin, `https://xpui.app.spotify.com`.
- `GET /lists` returns the full map.
- `POST /lists` takes a map. The server merges it and returns the merged map.

### Extension

- **Storage:** lists move to the same timestamped map in `ru-filter:lists`. Existing `ru-filter:blocked` and `ru-filter:allowed` arrays convert once, with `t = 0`, so any later change on either side wins. The old keys are then removed.
- **Settings:** a new menu item, **Sync lists with server…**, is off by default. It opens a popup for the server URL and token, and is stored in `ru-filter:sync`.
- **When it syncs:** at startup, two seconds after any list change, and every 5 minutes. A sync posts the local map and replaces it with the merged result.
- **Errors:** a failed sync appears in the status popup's source health and never blocks filtering.
- **Reset:** _Reset artist (automatic)_ writes `state: "auto"` with a fresh `t` instead of deleting the entry, so the reset reaches the other side.

## Deployment

- **Code:** `/opt/ru-skipper`, containing `ruFilter.js` and `server/`.
- **Service:** a systemd unit `ru-skipper.service`:
  - runs as a dedicated system user `ruskip`, with state in `StateDirectory=ru-skipper` (`/var/lib/ru-skipper`);
  - `MemoryMax=96M` and `Restart=always`;
  - hardened with `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`;
  - reads secrets through `LoadCredential=` from root-only files in `/etc/ru-skipper/`: Spotify client ID, initial refresh token, bot token, owner chat ID and sync token. Rotated refresh tokens are saved in the state directory with mode 600.
- **Spotify app:** a development-mode app with redirect URI `http://127.0.0.1:8888/callback` and scopes `user-read-currently-playing user-read-playback-state user-modify-playback-state`. PKCE needs no client secret.
- **Login:** run `server/auth.js` once on the Mac, then send the refresh token to the server over SSH stdin, never as a command-line argument.
- **Tailscale:** `tailscale serve --bg --https=8443 http://127.0.0.1:8787`.
- **Dry run:** with `DRY_RUN=1` the service posts "Would skip …" to Telegram without skipping. It's on for the first day of real use.

## Error handling

- **Spotify:**
  - 401 refreshes the token once, then retries;
  - 429 waits for `Retry-After`;
  - 5xx and network errors back off exponentially, up to 60 s;
  - `invalid_grant` stops polling and alerts. Running `auth.js` again fixes it.
- **Lookups:** failures follow the extension's rules: a 5-minute retry backoff, and decisions with partial information after the deadline.
- **Telegram:** errors are logged and retried with backoff. Playback checks keep running without Telegram.
- **Files:** a corrupt state file is moved aside as `*.corrupt-<time>` and the service starts with an empty file. Losing the lookup cache is harmless, and the lists recover from the extension at the next sync.

## Testing

`node --test` runs the existing extension tests plus new server tests:

- **`lists.js`:** merging takes the newer change per artist, conversion of the old arrays, and `auto` overriding older blocks.
- **Decision loop:** mocked Spotify, Wikidata, MusicBrainz and Telegram, injected as functions. Cases:
  - a Russian artist is skipped;
  - a Ukrainian override is kept;
  - the double-skip guard holds back the second skip;
  - the loop guard pauses playback;
  - a 429 is honored;
  - `invalid_grant` stops polling and alerts;
  - dry-run mode skips nothing.
- **Telegram:** command parsing for links, URIs and bare `/block`; messages from other chats are ignored.
- **Sync endpoint:** requests without a token are rejected, CORS answers only the Spotify origin, and a POST merges.
- **Extension:** the existing integration tests gain sync scenarios: conversion of old lists, push after a change, and taking the server's newer entries.

## Out of scope

- Hiding tracks in the mobile app. The Web API can't change what the app shows.
- Genre-based detection on the server.
- More than one Spotify account.
