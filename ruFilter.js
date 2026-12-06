// NAME: Russian Filter
// AUTHOR: koza4e4ok
// DESCRIPTION: Auto-skips Russian songs and dims or hides them in track lists.

const RuFilterCore = (() => {
  const NON_RU_LETTERS = /[іїєґўәғқңөұүһҗ]/i;
  const RU_ONLY_LETTERS = /[ыэё]/i;
  const RU_WORDS = new Set([
    "что",
    "это",
    "этот",
    "эта",
    "эти",
    "меня",
    "тебя",
    "себя",
    "мне",
    "когда",
    "если",
    "нет",
    "только",
    "любовь",
    "любви",
    "сердце",
    "ночь",
    "город",
    "был",
    "была",
    "было",
    "были",
    "будет",
    "сегодня",
    "всегда",
    "никогда",
    "сейчас",
    "здесь",
    "очень",
    "теперь",
    "время",
    "жизнь",
    "глаза",
    "огонь",
    "танцуй",
    "девочка",
    "еще",
    "пусть",
    "хорошо",
    "плохо",
    "может",
  ]);
  const COUNTRY_RU = "RU";
  const COUNTRY_UA = "UA";

  function textVerdict(text) {
    if (!text) return null;
    if (NON_RU_LETTERS.test(text)) return "non-ru";
    if (RU_ONLY_LETTERS.test(text)) return "ru";
    const words = text.toLowerCase().match(/[а-я]+/g);
    if (words && words.some((w) => RU_WORDS.has(w))) return "ru";
    return null;
  }

  function isRussianByCountries(countries) {
    if (!countries || countries.length === 0) return false;
    return countries.includes(COUNTRY_RU) && !countries.includes(COUNTRY_UA);
  }

  function idFromUri(uri) {
    if (typeof uri !== "string") return null;
    const m =
      uri.match(/^spotify:artist:([A-Za-z0-9]+)$/) ||
      uri.match(/\/artist\/([A-Za-z0-9]+)/);
    return m ? m[1] : null;
  }

  // track: { title, album, artists: [{ id, name }] }
  // ctx: { blocked: Set, allowed: Set, countriesOf: (id) => string[] | undefined, useText, useCountry }
  // Returns { verdict: "blocked" | "allowed" | "pending", reason?, artist? }
  function evaluateTrack(track, ctx) {
    const artists = track.artists || [];
    if (artists.some((a) => a.id && ctx.allowed.has(a.id)))
      return { verdict: "allowed", reason: "allowlist" };

    const manual = artists.find((a) => a.id && ctx.blocked.has(a.id));
    if (manual)
      return {
        verdict: "blocked",
        reason: "blocked artist",
        artist: manual.name,
      };

    let pending = false;
    if (ctx.useCountry) {
      for (const a of artists) {
        if (!a.id) continue;
        const countries = ctx.countriesOf(a.id);
        if (countries === undefined) pending = true;
        else if (isRussianByCountries(countries))
          return {
            verdict: "blocked",
            reason: "Russian artist",
            artist: a.name,
          };
      }
    }

    if (ctx.useText) {
      const title = textVerdict(track.title);
      if (title === "ru")
        return { verdict: "blocked", reason: "Russian title" };
      if (title !== "non-ru") {
        const byName = artists.find((a) => textVerdict(a.name) === "ru");
        if (byName)
          return {
            verdict: "blocked",
            reason: "Russian artist name",
            artist: byName.name,
          };
        if (textVerdict(track.album) === "ru")
          return { verdict: "blocked", reason: "Russian album title" };
      }
    }

    return pending ? { verdict: "pending" } : { verdict: "allowed" };
  }

  return { textVerdict, isRussianByCountries, idFromUri, evaluateTrack };
})();

if (typeof module === "object" && module.exports) {
  module.exports = RuFilterCore;
} else {
  (async function ruFilter() {
    while (
      !Spicetify?.Player?.addEventListener ||
      !Spicetify?.Menu ||
      !Spicetify?.ContextMenu ||
      !Spicetify?.LocalStorage ||
      !Spicetify?.CosmosAsync
    ) {
      await new Promise((r) => setTimeout(r, 300));
    }

    const { evaluateTrack, idFromUri } = RuFilterCore;
    const KEY = "ru-filter:";
    const DAY = 24 * 60 * 60 * 1000;
    const FOUND_TTL = 180 * DAY;
    const NOT_FOUND_TTL = 30 * DAY;
    const WIKIDATA_BATCH = 50;
    const MB_INTERVAL_MS = 1100;
    const MAX_SKIPS = 15;
    const SKIP_WINDOW_MS = 20000;

    const load = (name, fallback) => {
      try {
        const raw = Spicetify.LocalStorage.get(KEY + name);
        return raw ? JSON.parse(raw) : fallback;
      } catch {
        return fallback;
      }
    };
    const save = (name, value) =>
      Spicetify.LocalStorage.set(KEY + name, JSON.stringify(value));

    const settings = Object.assign(
      {
        enabled: true,
        hideInLists: false,
        useCountry: true,
        useText: true,
        notify: true,
      },
      load("settings", {}),
    );
    const blocked = new Set(load("blocked", []));
    const allowed = new Set(load("allowed", []));
    const countryCache = load("countries", {});
    const artistNames = load("names", {});

    const saveSettings = () => save("settings", settings);
    const saveLists = () => {
      save("blocked", [...blocked]);
      save("allowed", [...allowed]);
      save("names", artistNames);
    };
    let cacheSaveTimer = null;
    const saveCacheSoon = () => {
      clearTimeout(cacheSaveTimer);
      cacheSaveTimer = setTimeout(() => save("countries", countryCache), 1000);
    };

    const countriesOf = (id) => {
      const entry = countryCache[id];
      if (!entry) return undefined;
      const ttl = entry.c.length ? FOUND_TTL : NOT_FOUND_TTL;
      return Date.now() - entry.t > ttl ? undefined : entry.c;
    };
    const ctx = () => ({
      blocked,
      allowed,
      countriesOf,
      useText: settings.useText,
      useCountry: settings.useCountry,
    });

    // ---- Country lookups: Wikidata (batched) first, MusicBrainz fallback for priority artists ----

    const QID_TO_CODE = { Q159: "RU", Q212: "UA" };
    const inFlight = new Map();
    let wdQueue = new Set();
    let wdTimer = null;
    const mbQueue = [];
    let mbRunning = false;

    function setCountries(id, codes) {
      countryCache[id] = { c: [...new Set(codes)], t: Date.now() };
      saveCacheSoon();
    }

    async function wikidataBatch(ids) {
      const values = ids.map((id) => `"${id}"`).join(" ");
      const query = `SELECT ?sid ?c WHERE { VALUES ?sid { ${values} } ?item wdt:P1902 ?sid. OPTIONAL { ?item wdt:P27|wdt:P495 ?c } }`;
      const res = await fetch(
        `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`,
        {
          headers: { Accept: "application/sparql-results+json" },
        },
      );
      if (!res.ok) throw new Error(`Wikidata ${res.status}`);
      const json = await res.json();
      const found = new Map();
      for (const b of json.results.bindings) {
        const sid = b.sid.value;
        if (!found.has(sid)) found.set(sid, []);
        if (b.c) {
          const qid = b.c.value.split("/").pop();
          found.get(sid).push(QID_TO_CODE[qid] || qid);
        }
      }
      return found;
    }

    async function musicbrainzLookup(id) {
      const url = `https://musicbrainz.org/ws/2/url?resource=${encodeURIComponent(`https://open.spotify.com/artist/${id}`)}&inc=artist-rels&fmt=json`;
      const res = await fetch(url, { headers: { Accept: "application/json" } });
      if (res.status === 404) return [];
      if (!res.ok) throw new Error(`MusicBrainz ${res.status}`);
      const json = await res.json();
      return (json.relations || [])
        .map((r) => r.artist?.country)
        .filter(Boolean);
    }

    async function runMusicBrainz() {
      if (mbRunning) return;
      mbRunning = true;
      while (mbQueue.length) {
        const { id, resolve } = mbQueue.shift();
        try {
          setCountries(id, await musicbrainzLookup(id));
        } catch (e) {
          console.warn("[ru-filter]", e);
        }
        resolve();
        await new Promise((r) => setTimeout(r, MB_INTERVAL_MS));
      }
      mbRunning = false;
    }

    function flushWikidata() {
      wdTimer = null;
      const batch = [...wdQueue];
      wdQueue = new Set();
      for (let i = 0; i < batch.length; i += WIKIDATA_BATCH) {
        const ids = batch.slice(i, i + WIKIDATA_BATCH);
        wikidataBatch(ids)
          .then((found) => {
            for (const id of ids) {
              const job = inFlight.get(id);
              if (found.has(id) && found.get(id).length) {
                setCountries(id, found.get(id));
                job?.resolve();
              } else if (job?.priority) {
                mbQueue.push({ id, resolve: job.resolve });
                runMusicBrainz();
              } else {
                setCountries(id, []);
                job?.resolve();
              }
            }
          })
          .catch((e) => {
            console.warn("[ru-filter]", e);
            ids.forEach((id) => inFlight.get(id)?.resolve());
          })
          .finally(() => ids.forEach((id) => inFlight.delete(id)));
      }
      refreshListsSoon();
    }

    function lookup(ids, priority = false) {
      if (!settings.useCountry) return Promise.resolve();
      const promises = [];
      for (const id of ids) {
        if (!id || countriesOf(id) !== undefined) continue;
        const existing = inFlight.get(id);
        if (existing) {
          if (priority) existing.priority = true;
          promises.push(existing.promise);
          continue;
        }
        const job = { priority };
        job.promise = new Promise((resolve) => {
          job.resolve = () => {
            resolve();
            refreshListsSoon();
          };
        });
        inFlight.set(id, job);
        wdQueue.add(id);
        promises.push(job.promise);
      }
      if (wdQueue.size && !wdTimer)
        wdTimer = setTimeout(flushWikidata, priority ? 50 : 400);
      return Promise.all(promises);
    }

    // ---- Playback: skip blocked tracks ----

    function trackFromItem(item) {
      if (!item) return null;
      const meta = item.metadata || {};
      let artists = (item.artists || []).map((a) => ({
        id: idFromUri(a.uri),
        name: a.name,
      }));
      if (!artists.length) {
        for (let i = 0; i < 20; i++) {
          const suffix = i === 0 ? "" : `:${i}`;
          const uri = meta[`artist_uri${suffix}`];
          const name = meta[`artist_name${suffix}`];
          if (!uri && !name) break;
          artists.push({ id: idFromUri(uri), name });
        }
      }
      return {
        uri: item.uri,
        title: item.name || meta.title,
        album: item.album?.name || meta.album_title,
        artists,
      };
    }

    const isMusic = (uri) =>
      typeof uri === "string" &&
      (uri.startsWith("spotify:track:") || uri.startsWith("spotify:local:"));
    let recentSkips = [];

    function skip(track, result) {
      const now = Date.now();
      recentSkips = recentSkips.filter((t) => now - t < SKIP_WINDOW_MS);
      if (recentSkips.length >= MAX_SKIPS) {
        Spicetify.Player.pause();
        Spicetify.showNotification(
          "Russian filter: too many Russian tracks in a row, paused playback.",
          true,
        );
        return;
      }
      recentSkips.push(now);
      Spicetify.Player.next();
      if (settings.notify) {
        const who = result.artist ? ` (${result.artist})` : "";
        Spicetify.showNotification(
          `Skipped: ${track.title} — ${result.reason}${who}`,
        );
      }
    }

    async function checkCurrent() {
      if (!settings.enabled) return;
      const item = Spicetify.Player.data?.item;
      const track = trackFromItem(item);
      if (!track || !isMusic(track.uri)) return;
      let result = evaluateTrack(track, ctx());
      if (result.verdict === "pending") {
        await Promise.race([
          lookup(
            track.artists.map((a) => a.id),
            true,
          ),
          new Promise((r) => setTimeout(r, 5000)),
        ]);
        if (Spicetify.Player.data?.item?.uri !== track.uri) return;
        result = evaluateTrack(track, ctx());
      }
      if (result.verdict === "blocked") skip(track, result);
      prefetchQueue();
    }

    function prefetchQueue() {
      const next = (Spicetify.Queue?.nextTracks || []).slice(0, 25);
      const ids = [];
      for (const t of next) {
        const track = trackFromItem(t.contextTrack || t);
        track?.artists.forEach((a) => a.id && ids.push(a.id));
      }
      lookup(ids, true);
    }

    Spicetify.Player.addEventListener("songchange", () => checkCurrent());
    checkCurrent();

    // ---- Track lists: dim or hide blocked rows ----

    const style = document.createElement("style");
    style.textContent = `
			[data-ru-filter="dim"] { opacity: 0.3; }
			[data-ru-filter="hide"] { display: none !important; }
		`;
    document.head.appendChild(style);

    function trackFromRow(row) {
      const artistLinks = [...row.querySelectorAll('a[href*="/artist/"]')];
      let artists = artistLinks.map((a) => ({
        id: idFromUri(a.getAttribute("href")),
        name: a.textContent,
      }));
      if (!artists.length) {
        const pageArtist = idFromUri(location.pathname);
        if (pageArtist) artists = [{ id: pageArtist, name: "" }];
      }
      const titleEl =
        row.querySelector(".main-trackList-rowTitle") ||
        row.querySelector('[data-encore-id="text"]');
      const albumEl = row.querySelector('a[href*="/album/"]');
      return {
        title: titleEl?.textContent,
        album: albumEl?.textContent,
        artists,
      };
    }

    function refreshLists() {
      const rows = document.querySelectorAll(".main-trackList-trackListRow");
      const pendingIds = [];
      for (const row of rows) {
        if (!settings.enabled) {
          row.removeAttribute("data-ru-filter");
          continue;
        }
        const track = trackFromRow(row);
        const result = evaluateTrack(track, ctx());
        if (result.verdict === "pending")
          track.artists.forEach((a) => a.id && pendingIds.push(a.id));
        if (result.verdict === "blocked") {
          row.setAttribute(
            "data-ru-filter",
            settings.hideInLists ? "hide" : "dim",
          );
          row.title = `Russian filter: ${result.reason}${result.artist ? ` (${result.artist})` : ""}`;
        } else if (row.hasAttribute("data-ru-filter")) {
          row.removeAttribute("data-ru-filter");
          row.removeAttribute("title");
        }
      }
      if (pendingIds.length) lookup(pendingIds);
    }

    let refreshTimer = null;
    function refreshListsSoon() {
      if (refreshTimer) return;
      refreshTimer = setTimeout(() => {
        refreshTimer = null;
        refreshLists();
      }, 250);
    }
    new MutationObserver(refreshListsSoon).observe(document.body, {
      childList: true,
      subtree: true,
    });

    // ---- Right-click menu on tracks and artists ----

    const parseUri = (uri) => {
      const m =
        typeof uri === "string" &&
        uri.match(/^spotify:(track|artist):([A-Za-z0-9]+)$/);
      return m ? { type: m[1], id: m[2] } : null;
    };

    async function primaryArtistOf(uri) {
      const parsed = parseUri(uri);
      if (parsed.type === "artist") {
        const id = parsed.id;
        let name = artistNames[id];
        if (!name) {
          try {
            name = (
              await Spicetify.CosmosAsync.get(
                `https://api.spotify.com/v1/artists/${id}`,
              )
            ).name;
          } catch {
            name = id;
          }
        }
        return { id, name };
      }
      const playing = trackFromItem(Spicetify.Player.data?.item);
      if (playing?.uri === uri && playing.artists[0]?.id) {
        return playing.artists[0];
      }
      const data = await Spicetify.CosmosAsync.get(
        `https://api.spotify.com/v1/tracks/${parsed.id}`,
      );
      const a = data.artists[0];
      return { id: a.id, name: a.name };
    }

    const isTrackOrArtist = (uris) => uris.length === 1 && !!parseUri(uris[0]);

    function menuAction(apply, message) {
      return async (uris) => {
        try {
          const artist = await primaryArtistOf(uris[0]);
          artistNames[artist.id] = artist.name;
          apply(artist.id);
          saveLists();
          refreshLists();
          Spicetify.showNotification(message(artist.name));
          if (blocked.has(artist.id)) checkCurrent();
        } catch (e) {
          console.error("[ru-filter]", e);
          Spicetify.showNotification(
            "Russian filter: couldn't read this track's artist.",
            true,
          );
        }
      };
    }

    new Spicetify.ContextMenu.SubMenu(
      "Russian filter",
      [
        new Spicetify.ContextMenu.Item(
          "Block artist",
          menuAction(
            (id) => {
              allowed.delete(id);
              blocked.add(id);
            },
            (name) => `Blocked ${name}`,
          ),
        ),
        new Spicetify.ContextMenu.Item(
          "Always allow artist",
          menuAction(
            (id) => {
              blocked.delete(id);
              allowed.add(id);
            },
            (name) => `${name} will never be filtered`,
          ),
        ),
        new Spicetify.ContextMenu.Item(
          "Reset artist (automatic)",
          menuAction(
            (id) => {
              blocked.delete(id);
              allowed.delete(id);
            },
            (name) => `${name} is back to automatic detection`,
          ),
        ),
      ],
      isTrackOrArtist,
    ).register();

    // ---- Profile menu settings ----

    const toggle = (label, key, after) =>
      new Spicetify.Menu.Item(label, settings[key], (self) => {
        settings[key] = !settings[key];
        self.setState(settings[key]);
        saveSettings();
        after?.();
        refreshLists();
      });

    new Spicetify.Menu.SubMenu("Russian filter", [
      toggle("Enabled", "enabled", checkCurrent),
      toggle("Hide in lists (instead of dimming)", "hideInLists"),
      toggle("Look up artist country online", "useCountry"),
      toggle("Detect Russian titles and names", "useText"),
      toggle("Notify when skipping", "notify"),
      new Spicetify.Menu.Item("Show blocked / allowed artists", false, () => {
        const escape = (s) =>
          String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
        const list = (set) =>
          [...set].map((id) => escape(artistNames[id] || id)).join(", ") ||
          "none";
        Spicetify.PopupModal.display({
          title: "Russian filter",
          content: `<p><b>Blocked (${blocked.size}):</b> ${list(blocked)}</p><br><p><b>Always allowed (${allowed.size}):</b> ${list(allowed)}</p><br><p>Country cache: ${Object.keys(countryCache).length} artists</p>`,
        });
      }),
      new Spicetify.Menu.Item("Clear country cache", false, () => {
        for (const id of Object.keys(countryCache)) delete countryCache[id];
        save("countries", countryCache);
        refreshLists();
        Spicetify.showNotification("Russian filter: country cache cleared");
      }),
    ]).register();

    refreshLists();
  })();
}
