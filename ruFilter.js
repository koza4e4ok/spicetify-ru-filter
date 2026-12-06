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

  const GENRE_RU = "RU-G";
  const GENRE_UA = "UA-G";

  function genreCodes(genres) {
    const codes = [];
    if (!genres) return codes;
    if (genres.some((g) => /\brussian\b/i.test(g))) codes.push(GENRE_RU);
    if (genres.some((g) => /\bukrainian\b/i.test(g))) codes.push(GENRE_UA);
    return codes;
  }

  function isRussianByCountries(countries) {
    if (!countries || countries.length === 0) return false;
    const ru = countries.includes(COUNTRY_RU) || countries.includes(GENRE_RU);
    const ua = countries.includes(COUNTRY_UA) || countries.includes(GENRE_UA);
    return ru && !ua;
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
            reason: countries.includes(COUNTRY_RU)
              ? "Russian artist"
              : "Russian genre",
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

  return {
    textVerdict,
    genreCodes,
    isRussianByCountries,
    idFromUri,
    evaluateTrack,
  };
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

    const { evaluateTrack, idFromUri, genreCodes } = RuFilterCore;
    const KEY = "ru-filter:";
    const DAY = 24 * 60 * 60 * 1000;
    const FOUND_TTL = 180 * DAY;
    const NOT_FOUND_TTL = 30 * DAY;
    const PARTIAL_TTL = 60 * 60 * 1000;
    const RETRY_AFTER_MS = 5 * 60 * 1000;
    const LOOKUP_BATCH = 50;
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
        useGenres: true,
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

    // Cache entry: { c: country codes (Wikidata/MusicBrainz) | undefined, g: genre codes | undefined, partial?, t }
    // undefined means that source wasn't looked up yet.
    const countriesOf = (id) => {
      const entry = countryCache[id];
      if (!entry) return undefined;
      if (settings.useCountry && entry.c === undefined) return undefined;
      if (settings.useGenres && entry.g === undefined) return undefined;
      const codes = [
        ...(settings.useCountry ? entry.c : []),
        ...(settings.useGenres ? entry.g : []),
      ];
      const ttl = entry.partial
        ? PARTIAL_TTL
        : codes.length || entry.c?.length || entry.g?.length
          ? FOUND_TTL
          : NOT_FOUND_TTL;
      return Date.now() - entry.t > ttl ? undefined : codes;
    };
    const ctx = () => ({
      blocked,
      allowed,
      countriesOf,
      useText: settings.useText,
      useCountry: settings.useCountry || settings.useGenres,
    });

    // ---- Lookups: Spotify genres + Wikidata (batched), MusicBrainz fallback for priority artists ----

    const QID_TO_CODE = { Q159: "RU", Q212: "UA" };
    const inFlight = new Map();
    const failedUntil = new Map();
    let queue = new Set();
    let flushTimer = null;
    const mbQueue = [];
    let mbRunning = false;

    function setEntry(id, patch) {
      const old = countryCache[id] || {};
      countryCache[id] = { c: old.c, g: old.g, ...patch, t: Date.now() };
      if (!patch.partial) delete countryCache[id].partial;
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

    async function spotifyGenres(ids, priorityIds) {
      const found = new Map();
      try {
        const res = await Spicetify.CosmosAsync.get(
          `https://api.spotify.com/v1/artists?ids=${ids.join(",")}`,
        );
        if (!Array.isArray(res?.artists))
          throw new Error("Spotify artists: unexpected response");
        for (const a of res.artists) if (a?.id) found.set(a.id, a.genres || []);
        return found;
      } catch (e) {
        if (!priorityIds.length) throw e;
        console.warn("[ru-filter] batch genres failed, trying one by one", e);
      }
      for (const id of priorityIds.slice(0, 5)) {
        const a = await Spicetify.CosmosAsync.get(
          `https://api.spotify.com/v1/artists/${id}`,
        );
        if (a?.id) found.set(a.id, a.genres || []);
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
          setEntry(id, { c: await musicbrainzLookup(id) });
        } catch (e) {
          console.warn("[ru-filter]", e);
          setEntry(id, { c: [], partial: true });
        }
        resolve();
        await new Promise((r) => setTimeout(r, MB_INTERVAL_MS));
      }
      mbRunning = false;
    }

    async function lookupBatch(ids) {
      const jobs = new Map(ids.map((id) => [id, inFlight.get(id)]));
      const priorityIds = ids.filter((id) => jobs.get(id)?.priority);
      const [wd, genres] = await Promise.allSettled([
        settings.useCountry ? wikidataBatch(ids) : Promise.resolve(null),
        settings.useGenres
          ? spotifyGenres(ids, priorityIds)
          : Promise.resolve(null),
      ]);
      if (wd.status === "rejected") console.warn("[ru-filter]", wd.reason);
      if (genres.status === "rejected")
        console.warn("[ru-filter]", genres.reason);
      const wdOk = settings.useCountry && wd.status === "fulfilled";
      const genresOk = settings.useGenres && genres.status === "fulfilled";

      for (const id of ids) {
        const job = jobs.get(id);
        const done = () => {
          inFlight.delete(id);
          job?.resolve();
        };
        if (!wdOk && !genresOk) {
          failedUntil.set(id, Date.now() + RETRY_AFTER_MS);
          done();
          continue;
        }
        const patch = {};
        if (settings.useGenres)
          patch.g = genresOk ? genreCodes(genres.value.get(id)) : [];
        if (settings.useCountry) patch.c = wdOk ? wd.value.get(id) || [] : [];
        if ((settings.useCountry && !wdOk) || (settings.useGenres && !genresOk))
          patch.partial = true;

        const needsMusicBrainz =
          wdOk && job?.priority && patch.c.length === 0 && !patch.g?.length;
        setEntry(id, needsMusicBrainz ? { ...patch, c: undefined } : patch);
        if (needsMusicBrainz) {
          mbQueue.push({ id, resolve: done });
          runMusicBrainz();
        } else {
          done();
        }
      }
    }

    function flush() {
      flushTimer = null;
      const batch = [...queue];
      queue = new Set();
      for (let i = 0; i < batch.length; i += LOOKUP_BATCH) {
        lookupBatch(batch.slice(i, i + LOOKUP_BATCH)).catch((e) =>
          console.error("[ru-filter]", e),
        );
      }
    }

    function lookup(ids, priority = false) {
      if (!settings.useCountry && !settings.useGenres) return Promise.resolve();
      const promises = [];
      const now = Date.now();
      for (const id of ids) {
        if (!id || countriesOf(id) !== undefined) continue;
        if ((failedUntil.get(id) || 0) > now) continue;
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
        queue.add(id);
        promises.push(job.promise);
      }
      if (queue.size && !flushTimer)
        flushTimer = setTimeout(flush, priority ? 50 : 400);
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
      toggle("Use Spotify genre tags", "useGenres"),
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
          content: `<p><b>Blocked (${blocked.size}):</b> ${list(blocked)}</p><br><p><b>Always allowed (${allowed.size}):</b> ${list(allowed)}</p><br><p>Lookup cache: ${Object.keys(countryCache).length} artists</p>`,
        });
      }),
      new Spicetify.Menu.Item("Clear lookup cache", false, () => {
        for (const id of Object.keys(countryCache)) delete countryCache[id];
        save("countries", countryCache);
        refreshLists();
        failedUntil.clear();
        Spicetify.showNotification("Russian filter: lookup cache cleared");
      }),
    ]).register();

    refreshLists();
  })();
}
