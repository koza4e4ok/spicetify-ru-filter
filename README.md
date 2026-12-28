# Russian Filter for Spicetify

A [Spicetify](https://spicetify.app) extension that keeps Russian music out of your Spotify:

- **Auto-skips** Russian songs as soon as they start playing.
- **Dims or hides** them in playlists, albums, search results and the queue.
- Lets you **block** or **always allow** any artist from the right-click menu.

Spotify itself has no way to filter music by language, so this fills the gap.

![Preview](preview.png)

## How it decides

Checks run in this order:

1. **Your lists.** An artist you marked _Always allow_ is never filtered. An artist you blocked always is.
2. **Artist country and genre.** If any artist on the track is Russian, it's blocked. Two signals are combined:
   - **Country** from [Wikidata](https://www.wikidata.org) (citizenship or country of origin), falling back to [MusicBrainz](https://musicbrainz.org). Both are matched by the artist's exact Spotify ID, never by name, so artists who share a name aren't confused.
   - **Spotify's own genre tags**, such as _russian pop_ or _russian hip hop_. This catches artists with Latin-script names that the open databases don't know.

   A Ukrainian country or a _ukrainian …_ genre tag always wins over a Russian signal. Results are cached locally for 180 days.

3. **Text.** The title, artist names and album title are checked for Russian:
   - letters only Russian uses: ы, э, ё;
   - common Russian words that differ in Ukrainian, such as что, это, тебя, любовь, сердце.

   Text containing letters Russian doesn't have counts as **not Russian**: Ukrainian і ї є ґ, Belarusian ў, and the extra letters of Kazakh, Kyrgyz, Tatar and similar languages. Bulgarian and Serbian are left alone as well.

If too many tracks in a row are Russian, the extension pauses playback instead of skipping forever.

## Install

### From Marketplace

Open **Marketplace** in Spotify, go to **Extensions** and search for **Russian Filter**.

### Manually

1. Download [`ruFilter.js`](ruFilter.js) into your Spicetify `Extensions` folder (`spicetify path userdata` shows where it is; on macOS and Linux it's `~/.config/spicetify/Extensions`).
2. Run:

   ```bash
   spicetify config extensions ruFilter.js
   spicetify apply
   ```

## Usage

- **Right-click a song or artist → Russian filter** to _Block artist_, _Always allow artist_ or _Reset artist (automatic)_. On a song, this applies to its first-listed artist. The artist is read from the row on screen or the player when possible, otherwise from Spotify's own GraphQL API (the same one its _Go to artist_ menu uses), so it works even when Spotify's public Web API is rate-limited.
- **Click your avatar (top right) → Russian filter** for settings:
  - turn the filter on or off;
  - hide blocked tracks instead of dimming them;
  - turn the online country lookup on or off;
  - turn the Spotify genre check on or off;
  - turn title and name detection on or off;
  - turn skip notifications on or off;
  - see your blocked and allowed artists, and how each lookup source is doing this session (useful when something isn't caught);
  - clear the lookup cache.

Hover over a dimmed track to see why it was flagged.

## Limitations

- **Home and recommendations aren't hidden.** Blocked tracks still appear there; they just won't play.
- **Soviet-era artists** are usually listed as Soviet Union rather than Russia, so they're only caught by title, by name, or when you block them yourself.
- **Russian artists with Latin-script names** are caught only if Spotify tags them with a Russian genre or Wikidata or MusicBrainz knows their country. Otherwise, block them once from the right-click menu.
- **First lookup may let a few seconds of audio through.** A track by an artist that isn't cached yet plays until the lookups answer, usually well under a second. Wikidata is sometimes slow, so lookups give up after 4 seconds and the decision is made with whatever is known by then. Upcoming tracks in your queue are looked up in advance, and track lists are dimmed as soon as the first source answers.

## Privacy

The country lookup sends only Spotify artist IDs to Wikidata and MusicBrainz. No account data is sent. Genre tags and track artists come from Spotify itself. You can turn either lookup off in settings and rely on text detection and your own lists. All lists and the cache are stored locally in Spotify.

## Skipping on your phone and other devices (optional)

Spotify's mobile apps can't run extensions. If you have Spotify Premium and a small always-on Linux server, the skipper in [`server/`](server) skips Russian songs on every device on your account: phone, car, speakers and the web player. It uses the same detection rules as the extension. It can't use Spotify's genre tags, because Spotify no longer gives them to small developer apps.

- **How it works:** it checks what's playing through the Spotify Web API: every 3 seconds while music plays (and right when each song should end), every 5 seconds during the first 10 minutes of a pause, and every 30 seconds otherwise. Expect up to 3 seconds of a Russian song you pick yourself before it's skipped, or up to 30 seconds when you start playback after a long break. When the desktop app with this extension is open, the server waits until 1.5 seconds into the song so the extension can skip first.
- **Spotify quota:** Spotify counts the requests of all your development-mode apps against one quota per developer account. When it's used up, Spotify asks the skipper to wait, sometimes for hours; the skipper posts once when skipping is off and when it will try again.
- **Telegram control:** each skip is posted to a Telegram bot with an **Allow artist** button. `/block` blocks the artist playing now; `/block`, `/allow` and `/reset` also accept Spotify links. `/lists`, `/status`, `/pause` and `/resume` are there too. If another program already reads your bot's messages, add `TELEGRAM_POLL=0` to `/etc/ru-skipper/env`: the skipper then only posts messages, without buttons or commands.
- **Speakers that refuse:** some speakers, such as a Sonos playing through Spotify Connect, ignore skips from the Web API. If you run a home server with a `POST /sonos/skip-song` endpoint (body `{title, artist}`, reply `{skipped}`), set `HOME_MCP_URL` in `/etc/ru-skipper/env` and put its token in `/etc/ru-skipper/home-token`, and the skipper asks it instead. Otherwise you get a message.
- **List sync:** profile menu → **Russian filter → Sync lists with server…** keeps the extension's blocked and allowed artists in sync with the server. Sync is off until you enter a server address and token.

Setup, on a server with Node.js 24+, systemd and (for list sync) Tailscale:

1. Create an app in the [Spotify developer dashboard](https://developer.spotify.com/dashboard) with redirect URI `http://127.0.0.1:8888/callback`, and copy its client ID.
2. Run `sudo bash deploy/install.sh` on the server. It lists the secret files it needs in `/etc/ru-skipper/`.
3. Create those files (mode 600):
   - `spotify-client-id`;
   - `spotify-refresh-token`: run `node server/auth.js <client id>` on a computer with a browser, and pipe its output to the server;
   - `telegram-bot-token` and `telegram-chat-id`: your bot's token and your own chat ID (send the bot any message first);
   - `sync-token`: for example from `openssl rand -hex 32`.
4. Run `sudo bash deploy/install.sh` again. The service starts in dry-run mode: it reports what it would skip without skipping. To start skipping, set `DRY_RUN=0` in `/etc/ru-skipper/env` and run `sudo systemctl restart ru-skipper`.
5. For list sync, publish the endpoint inside your tailnet with `sudo tailscale serve --bg --https=8443 http://127.0.0.1:8787`. Then enter `https://<server's tailnet name>:8443` and the sync token in the extension.

## Development

The extension is plain JavaScript with no dependencies. Unit tests cover the detection logic, and integration tests run the whole extension against a mocked Spicetify (including its GraphQL client), Spotify API, Wikidata and MusicBrainz. Both use Node's built-in test runner:

```bash
node --test
```

## License

[MIT](LICENSE)
