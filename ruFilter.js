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

  const BASE62 =
    "0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

  function base62ToHex(id) {
    let n = 0n;
    for (const ch of id) n = n * 62n + BigInt(BASE62.indexOf(ch));
    return n.toString(16).padStart(32, "0");
  }

  function hexToBase62(hex) {
    let n = BigInt("0x" + hex);
    let out = "";
    while (n > 0n) {
      out = BASE62[Number(n % 62n)] + out;
      n /= 62n;
    }
    return out.padStart(22, "0");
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

  // lists: { [artistId]: { state: "blocked" | "allowed" | "auto", name, t } }
  // The newer change per artist wins; on a tie the first map's entry stays.
  function mergeLists(a, b) {
    const out = { ...a };
    for (const [id, entry] of Object.entries(b || {}))
      if (!out[id] || entry.t > out[id].t) out[id] = entry;
    return out;
  }

  function listsFromLegacy(blocked, allowed, names) {
    const lists = {};
    for (const id of blocked || [])
      lists[id] = { state: "blocked", name: names?.[id] || "", t: 0 };
    for (const id of allowed || [])
      lists[id] = { state: "allowed", name: names?.[id] || "", t: 0 };
    return lists;
  }

  function listSets(lists) {
    const blocked = new Set();
    const allowed = new Set();
    for (const [id, entry] of Object.entries(lists || {})) {
      if (entry.state === "blocked") blocked.add(id);
      else if (entry.state === "allowed") allowed.add(id);
    }
    return { blocked, allowed };
  }

  return {
    textVerdict,
    genreCodes,
    isRussianByCountries,
    idFromUri,
    base62ToHex,
    hexToBase62,
    evaluateTrack,
    mergeLists,
    listsFromLegacy,
    listSets,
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

    const {
      evaluateTrack,
      idFromUri,
      genreCodes,
      base62ToHex,
      hexToBase62,
      listsFromLegacy,
      listSets,
      mergeLists,
    } = RuFilterCore;
    const KEY = "ru-filter:";
    const DAY = 24 * 60 * 60 * 1000;
    const FOUND_TTL = 180 * DAY;
    const NOT_FOUND_TTL = 30 * DAY;
    const RETRY_AFTER_MS = 5 * 60 * 1000;
    const LOOKUP_BATCH = 50;
    const MB_INTERVAL_MS = 1100;
    const FETCH_TIMEOUT_MS = 4000;
    const LIST_LOOKUP_DELAY_MS = 150;
    const SKIP_DECISION_DEADLINE_MS = 4500;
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
    const save = (name, value) => {
      try {
        Spicetify.LocalStorage.set(KEY + name, JSON.stringify(value));
      } catch (e) {
        console.warn(`[ru-filter] saving ${name} failed`, e);
        // Deferred: this can run at startup, before the health map exists.
        setTimeout(() => record("Storage", e));
      }
    };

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
    const countryCache = load("countries", {});
    const artistNames = load("names", {});
    let lists = load("lists", null);
    // An older version may have changed the legacy arrays meanwhile.
    lists = mergeLists(
      lists || {},
      listsFromLegacy(load("blocked", []), load("allowed", []), artistNames),
    );
    const blocked = new Set();
    const allowed = new Set();
    const rebuildSets = () => {
      const sets = listSets(lists);
      blocked.clear();
      allowed.clear();
      sets.blocked.forEach((id) => blocked.add(id));
      sets.allowed.forEach((id) => allowed.add(id));
    };
    rebuildSets();

    const saveSettings = () => save("settings", settings);
    const saveLists = () => {
      const sets = listSets(lists);
      save("lists", lists);
      save("blocked", [...sets.blocked]);
      save("allowed", [...sets.allowed]);
      save("names", artistNames);
    };
    saveLists();
    const setArtist = (id, state, name) => {
      lists[id] = { state, name: name || "", t: Date.now() };
      rebuildSets();
      saveLists();
      syncSoon();
    };
    let cacheSaveTimer = null;
    const saveCacheSoon = () => {
      clearTimeout(cacheSaveTimer);
      cacheSaveTimer = setTimeout(() => save("countries", countryCache), 1000);
    };

    // Cache entry: { c?: country codes (Wikidata/MusicBrainz), g?: genre codes (Spotify), t }.
    // A missing field means that source hasn't answered yet.
    const isFresh = (entry) => {
      if (!entry) return false;
      const found = entry.c?.length || entry.g?.length;
      return Date.now() - entry.t <= (found ? FOUND_TTL : NOT_FOUND_TTL);
    };

    // complete=false: use whatever sources have answered (track lists).
    // complete=true: wait until every enabled source has answered (skipping).
    const countriesOf = (id, complete) => {
      const e = countryCache[id];
      if (!isFresh(e)) return undefined;
      const hasC = settings.useCountry && e.c !== undefined;
      const hasG = settings.useGenres && e.g !== undefined;
      const missing =
        (settings.useCountry && !hasC) || (settings.useGenres && !hasG);
      if (complete ? missing : !hasC && !hasG) return undefined;
      return [...(hasC ? e.c : []), ...(hasG ? e.g : [])];
    };
    const ctx = (complete = false) => ({
      blocked,
      allowed,
      countriesOf: (id) => countriesOf(id, complete),
      useText: settings.useText,
      useCountry: settings.useCountry || settings.useGenres,
    });

    // ---- Lookups: Spotify genres + Wikidata (batched), MusicBrainz fallback for priority artists ----

    // Track being decided for skipping: { track, ids: Set }
    let current = null;
    let currentDeadline = null;
    const QID_TO_CODE = { Q159: "RU", Q212: "UA" };
    const inFlight = new Map();
    const failedUntil = new Map();
    let queue = new Set();
    let flushTimer = null;
    const mbQueue = [];
    let mbRunning = false;

    function setEntry(id, patch) {
      const old = isFresh(countryCache[id]) ? countryCache[id] : {};
      countryCache[id] = { ...old, ...patch, t: Date.now() };
      saveCacheSoon();
      refreshListsSoon();
      if (current?.ids.has(id)) evaluateCurrent(false);
    }

    function finishJob(id) {
      const job = inFlight.get(id);
      inFlight.delete(id);
      job?.resolve();
    }

    async function fetchJson(url, headers) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(url, { headers, signal: controller.signal });
        if (res.status === 404) return null;
        if (!res.ok) throw new Error(`${new URL(url).host} ${res.status}`);
        return await res.json();
      } finally {
        clearTimeout(timer);
      }
    }

    // Per-source success/failure counters, shown in the status popup.
    const health = {};
    function record(source, error) {
      const h = (health[source] ||= { ok: 0, failed: 0, lastError: "" });
      if (error) {
        h.failed++;
        h.lastError = String(error?.message || error).slice(0, 160);
      } else h.ok++;
    }

    // CosmosAsync often resolves with { error } or { code } instead of throwing.
    async function cosmosGet(url, headers) {
      const res = await Spicetify.CosmosAsync.get(url, undefined, headers);
      if (!res || res.error || res.code) {
        const err = res?.error;
        const status = err?.status || res?.code || "";
        const message = err?.message || res?.message || "empty response";
        throw new Error(`${new URL(url).host} ${status} ${message}`.trim());
      }
      return res;
    }

    const metadataUrl = (type, id) =>
      `https://spclient.wg.spotify.com/metadata/4/${type}/${base62ToHex(id)}?market=from_token`;

    // The metadata service answers in protobuf unless JSON is asked for explicitly.
    const metadataGet = (type, id) =>
      cosmosGet(metadataUrl(type, id), { Accept: "application/json" });

    // Spotify's own GraphQL client; definitions register lazily, so fall back to known hashes.
    const GQL_HASHES = {
      queryTrackArtists:
        "ee2b038198f5e62c679c3996584d9249bbee55fe69fc212271c56492a022c798",
      getTrack:
        "e7b1bf4e95cb3d733d48b442f93006e9712fd504e8b88d7a82e6e3bac9306a6b",
    };
    async function graphql(name, variables) {
      const request = Spicetify.GraphQL?.Request;
      if (typeof request !== "function") throw new Error("GraphQL unavailable");
      const def = Spicetify.GraphQL.Definitions?.[name] || {
        name,
        operation: "query",
        sha256Hash: GQL_HASHES[name],
        value: null,
      };
      const res = await request(def, variables);
      if (!res?.data) {
        const msg = res?.errors?.[0]?.message || "empty response";
        throw new Error(`GraphQL ${name}: ${msg}`);
      }
      return res.data;
    }

    const artistFromGql = (a) => ({
      id: idFromUri(a?.uri),
      name: a?.profile?.name || "",
    });

    async function wikidataBatch(ids) {
      const values = ids.map((id) => `"${id}"`).join(" ");
      const query = `SELECT ?sid ?c WHERE { VALUES ?sid { ${values} } ?item wdt:P1902 ?sid. OPTIONAL { ?item wdt:P27|wdt:P495 ?c } }`;
      const json = await fetchJson(
        `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`,
        { Accept: "application/sparql-results+json" },
      );
      const found = new Map();
      for (const b of json?.results?.bindings || []) {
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
        const res = await cosmosGet(
          `https://api.spotify.com/v1/artists?ids=${ids.join(",")}`,
        );
        if (!Array.isArray(res.artists))
          throw new Error("api.spotify.com unexpected response");
        for (const a of res.artists)
          if (a?.id && Array.isArray(a.genres)) found.set(a.id, a.genres);
        record("Spotify genres (Web API)");
        return found;
      } catch (e) {
        record("Spotify genres (Web API)", e);
        if (!priorityIds.length) throw e;
      }
      for (const id of priorityIds.slice(0, 5)) {
        try {
          const meta = await metadataGet("artist", id);
          if (!Array.isArray(meta.genre))
            throw new Error("metadata has no genre field");
          found.set(id, meta.genre);
          record("Spotify genres (metadata)");
          continue;
        } catch (e) {
          record("Spotify genres (metadata)", e);
        }
        try {
          const a = await cosmosGet(`https://api.spotify.com/v1/artists/${id}`);
          if (!Array.isArray(a.genres)) throw new Error("no genres field");
          found.set(id, a.genres);
          record("Spotify genres (Web API, single)");
        } catch (e) {
          record("Spotify genres (Web API, single)", e);
        }
      }
      return found;
    }

    async function musicbrainzLookup(id) {
      const json = await fetchJson(
        `https://musicbrainz.org/ws/2/url?resource=${encodeURIComponent(`https://open.spotify.com/artist/${id}`)}&inc=artist-rels&fmt=json`,
        { Accept: "application/json" },
      );
      return (json?.relations || [])
        .map((r) => r.artist?.country)
        .filter(Boolean);
    }

    async function runMusicBrainz() {
      if (mbRunning) return;
      mbRunning = true;
      while (mbQueue.length) {
        const urgent = mbQueue.findIndex((x) => x.urgent);
        const { id } = mbQueue.splice(urgent >= 0 ? urgent : 0, 1)[0];
        try {
          setEntry(id, { c: await musicbrainzLookup(id) });
          record("MusicBrainz");
        } catch (e) {
          record("MusicBrainz", e);
          failedUntil.set(id, Date.now() + RETRY_AFTER_MS);
        }
        finishJob(id);
        if (mbQueue.length)
          await new Promise((r) => setTimeout(r, MB_INTERVAL_MS));
      }
      mbRunning = false;
    }

    async function lookupBatch(ids) {
      const jobs = new Map(ids.map((id) => [id, inFlight.get(id)]));
      const cIds = ids.filter((id) => jobs.get(id)?.needC);
      const gIds = ids.filter((id) => jobs.get(id)?.needG);
      const okC = new Set();
      const emptyC = new Set();
      const okG = new Set();

      const genresDone = gIds.length
        ? spotifyGenres(
            gIds,
            gIds.filter((id) => jobs.get(id)?.priority),
          )
            .then((found) => {
              for (const id of gIds) {
                if (!found.has(id)) continue;
                setEntry(id, { g: genreCodes(found.get(id)) });
                okG.add(id);
              }
            })
            .catch((e) => console.warn("[ru-filter]", e))
        : Promise.resolve();

      const countryDone = cIds.length
        ? wikidataBatch(cIds)
            .then((found) => {
              record("Wikidata");
              for (const id of cIds) {
                okC.add(id);
                const codes = found.get(id) || [];
                if (codes.length) setEntry(id, { c: codes });
                else emptyC.add(id);
              }
            })
            .catch((e) => record("Wikidata", e))
        : Promise.resolve();

      await Promise.all([genresDone, countryDone]);

      for (const id of ids) {
        const job = jobs.get(id);
        const allOk =
          (!job?.needC || okC.has(id)) && (!job?.needG || okG.has(id));
        if (!allOk) failedUntil.set(id, Date.now() + RETRY_AFTER_MS);
        if (emptyC.has(id)) {
          const genreSaysSomething = countryCache[id]?.g?.length;
          if (job?.priority && !genreSaysSomething) {
            mbQueue.push({ id, urgent: !!job.urgent });
            runMusicBrainz();
            continue;
          }
          setEntry(id, { c: [] });
        }
        finishJob(id);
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

    function lookup(ids, { priority = false, urgent = false } = {}) {
      if (!settings.useCountry && !settings.useGenres) return Promise.resolve();
      const promises = [];
      const now = Date.now();
      for (const id of new Set(ids)) {
        if (!id) continue;
        const existing = inFlight.get(id);
        if (existing) {
          existing.priority ||= priority;
          if (urgent) {
            existing.urgent = true;
            const queued = mbQueue.find((x) => x.id === id);
            if (queued) queued.urgent = true;
          }
          promises.push(existing.promise);
          continue;
        }
        if ((failedUntil.get(id) || 0) > now) continue;
        const e = isFresh(countryCache[id]) ? countryCache[id] : null;
        const needC = settings.useCountry && e?.c === undefined;
        const needG = settings.useGenres && e?.g === undefined;
        if (!needC && !needG) continue;
        const job = { priority, urgent, needC, needG };
        job.promise = new Promise((resolve) => (job.resolve = resolve));
        inFlight.set(id, job);
        queue.add(id);
        promises.push(job.promise);
      }
      if (queue.size && !flushTimer)
        flushTimer = setTimeout(flush, priority ? 0 : LIST_LOOKUP_DELAY_MS);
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

    // The playing track is re-evaluated whenever a lookup for one of its artists lands.
    // It's skipped once every enabled source has answered, or after a deadline with whatever is known.

    function evaluateCurrent(final) {
      if (!current) return;
      if (Spicetify.Player.data?.item?.uri !== current.track.uri) {
        current = null;
        return;
      }
      const result = evaluateTrack(current.track, ctx(!final));
      if (result.verdict === "pending" && !final) return;
      const track = current.track;
      current = null;
      clearTimeout(currentDeadline);
      if (result.verdict === "blocked") skip(track, result);
    }

    function checkCurrent() {
      clearTimeout(currentDeadline);
      current = null;
      if (!settings.enabled) return;
      const track = trackFromItem(Spicetify.Player.data?.item);
      if (!track || !isMusic(track.uri)) return;
      const ids = track.artists.map((a) => a.id).filter(Boolean);
      current = { track, ids: new Set(ids) };
      lookup(ids, { priority: true, urgent: true });
      evaluateCurrent(false);
      if (current)
        currentDeadline = setTimeout(
          () => evaluateCurrent(true),
          SKIP_DECISION_DEADLINE_MS,
        );
      prefetchQueue();
    }

    function prefetchQueue() {
      const next = (Spicetify.Queue?.nextTracks || []).slice(0, 25);
      const ids = [];
      for (const t of next) {
        const track = trackFromItem(t.contextTrack || t);
        track?.artists.forEach((a) => a.id && ids.push(a.id));
      }
      lookup(ids, { priority: true });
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

    // ---- List sync with a self-hosted server (optional, see server/ in the repo) ----

    const SYNC_INTERVAL_MS = 5 * 60 * 1000;
    const SYNC_DEBOUNCE_MS = 2000;
    const syncConfig = Object.assign({ url: "", token: "" }, load("sync", {}));
    let syncTimer = null;

    async function syncLists() {
      if (!syncConfig.url) return undefined;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        const res = await fetch(`${syncConfig.url.replace(/\/+$/, "")}/lists`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${syncConfig.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(lists),
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`sync server ${res.status}`);
        const remote = await res.json();
        const merged = mergeLists(lists, remote);
        const changed = JSON.stringify(merged) !== JSON.stringify(lists);
        lists = merged;
        if (changed) {
          rebuildSets();
          saveLists();
          refreshLists();
          checkCurrent();
        }
        record("List sync");
        return true;
      } catch (e) {
        record("List sync", e);
        return false;
      } finally {
        clearTimeout(timer);
      }
    }

    function syncSoon() {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(syncLists, SYNC_DEBOUNCE_MS);
    }

    // ---- Right-click menu on tracks and artists ----

    const parseUri = (uri) => {
      const m =
        typeof uri === "string" &&
        uri.match(/^spotify:(track|artist):([A-Za-z0-9]+)$/);
      return m ? { type: m[1], id: m[2] } : null;
    };

    // Cheapest first: the row that was right-clicked, the player and queue, then network.
    async function artistsOfTrack(trackId) {
      const uri = `spotify:track:${trackId}`;
      const link = document.querySelector(`a[href$="/track/${trackId}"]`);
      const row = link?.closest('.main-trackList-trackListRow, [role="row"]');
      if (row) {
        const t = trackFromRow(row);
        if (t.artists[0]?.id) return t.artists;
      }
      const items = [
        Spicetify.Player.data?.item,
        ...(Spicetify.Queue?.nextTracks || []).map((t) => t.contextTrack || t),
      ];
      for (const item of items) {
        const t = trackFromItem(item);
        if (t?.uri === uri && t.artists[0]?.id) return t.artists;
      }
      const sources = [
        [
          "Track info (GraphQL)",
          async () => {
            const data = await graphql("queryTrackArtists", { trackUri: uri });
            return (data.trackUnion?.artists?.items || []).map(artistFromGql);
          },
        ],
        [
          "Track info (GraphQL track)",
          async () => {
            const t = (await graphql("getTrack", { uri })).trackUnion;
            return [
              ...(t?.firstArtist?.items || []),
              ...(t?.otherArtists?.items || []),
            ].map(artistFromGql);
          },
        ],
        [
          "Track info (metadata)",
          async () =>
            ((await metadataGet("track", trackId)).artist || []).map((a) => ({
              id: hexToBase62(a.gid),
              name: a.name,
            })),
        ],
        [
          "Track info (Web API)",
          async () =>
            (
              (await cosmosGet(`https://api.spotify.com/v1/tracks/${trackId}`))
                .artists || []
            ).map((a) => ({ id: a.id, name: a.name })),
        ],
      ];
      const errors = [];
      for (const [source, load] of sources) {
        try {
          const artists = (await load()).filter((a) => a.id);
          if (!artists.length) throw new Error("no artists in response");
          record(source);
          return artists;
        } catch (e) {
          record(source, e);
          errors.push(`${source}: ${e.message}`);
        }
      }
      throw new Error(errors.join("; "));
    }

    async function primaryArtistOf(uri) {
      const parsed = parseUri(uri);
      if (parsed.type === "artist") {
        const id = parsed.id;
        let name =
          artistNames[id] ||
          document.querySelector(`a[href$="/artist/${id}"]`)?.textContent;
        if (!name) {
          try {
            name = (await metadataGet("artist", id)).name;
          } catch {}
        }
        return { id, name: name || id };
      }
      return (await artistsOfTrack(parsed.id))[0];
    }

    const isTrackOrArtist = (uris) => uris.length === 1 && !!parseUri(uris[0]);

    function menuAction(state, message) {
      return async (uris) => {
        try {
          const artist = await primaryArtistOf(uris[0]);
          artistNames[artist.id] = artist.name;
          setArtist(artist.id, state, artist.name);
          refreshLists();
          Spicetify.showNotification(message(artist.name));
          if (blocked.has(artist.id)) checkCurrent();
        } catch (e) {
          console.error("[ru-filter]", e);
          Spicetify.showNotification(
            `Russian filter: couldn't read this track's artist (${e.message})`,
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
          menuAction("blocked", (name) => `Blocked ${name}`),
        ),
        new Spicetify.ContextMenu.Item(
          "Always allow artist",
          menuAction("allowed", (name) => `${name} will never be filtered`),
        ),
        new Spicetify.ContextMenu.Item(
          "Reset artist (automatic)",
          menuAction(
            "auto",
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
      new Spicetify.Menu.Item("Show lists and status", false, () => {
        const escape = (s) =>
          String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
        const list = (set) =>
          [...set]
            .map((id) => escape(artistNames[id] || lists[id]?.name || id))
            .join(", ") || "none";
        const status =
          Object.entries(health)
            .map(
              ([source, h]) =>
                `${escape(source)}: ${h.ok} ok, ${h.failed} failed${h.lastError ? ` (last error: ${escape(h.lastError)})` : ""}`,
            )
            .join("<br>") || "none yet";
        Spicetify.PopupModal.display({
          title: "Russian filter",
          content: `<p><b>Blocked (${blocked.size}):</b> ${list(blocked)}</p><br><p><b>Always allowed (${allowed.size}):</b> ${list(allowed)}</p><br><p>Lookup cache: ${Object.keys(countryCache).length} artists</p><br><p><b>Lookups this session:</b><br>${status}</p>`,
        });
      }),
      new Spicetify.Menu.Item("Sync lists with server…", false, () => {
        const form = document.createElement("div");
        form.innerHTML = `<p>Keeps your blocked and allowed artists in sync with your own Russian Filter server. Leave the address empty to turn sync off.</p><br>
<label>Server address<br><input id="ru-sync-url" style="width:100%" placeholder="https://my-server.example:8443"></label><br><br>
<label>Token<br><input id="ru-sync-token" type="password" style="width:100%"></label><br><br>
<button id="ru-sync-save">Save</button>`;
        form.querySelector("#ru-sync-url").value = syncConfig.url;
        form.querySelector("#ru-sync-token").value = syncConfig.token;
        form.querySelector("#ru-sync-save").onclick = async () => {
          syncConfig.url = form.querySelector("#ru-sync-url").value.trim();
          syncConfig.token = form.querySelector("#ru-sync-token").value.trim();
          save("sync", syncConfig);
          Spicetify.PopupModal.hide();
          const ok = await syncLists();
          Spicetify.showNotification(
            ok === undefined
              ? "Russian filter: sync off"
              : ok
                ? "Russian filter: lists synced"
                : "Russian filter: sync failed (see Show lists and status)",
            ok === false,
          );
        };
        Spicetify.PopupModal.display({
          title: "Russian filter sync",
          content: form,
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
    syncLists();
    setInterval(syncLists, SYNC_INTERVAL_MS);
  })();
}
