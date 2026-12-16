const { readJson, writeJsonAtomic } = require("./files.js");

const DAY = 24 * 60 * 60 * 1000;
const FOUND_TTL = 180 * DAY;
const NOT_FOUND_TTL = 30 * DAY;
const RETRY_AFTER_MS = 5 * 60 * 1000;
const FETCH_TIMEOUT_MS = 10000;
// MusicBrainz answers 503 when it's busy; a second try a moment later usually works.
const MB_BUSY_RETRY_MS = 2000;
const BATCH = 50;
const ARTIST_ID = /^[A-Za-z0-9]{22}$/;
const QID_TO_CODE = { Q159: "RU", Q212: "UA" };
const USER_AGENT =
  "RussianFilterSkipper/1.0 (+https://github.com/koza4e4ok/spicetify-ru-filter)";

function createLookup({
  fetch,
  cacheFile,
  health,
  now = Date.now,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  mbIntervalMs = 1100,
  mbBusyRetryMs = MB_BUSY_RETRY_MS,
  log = () => {},
}) {
  const cache = readJson(cacheFile, {});
  const failedUntil = new Map();
  const inFlight = new Map();
  const mbQueue = [];
  let mbRunning = false;
  let saveTimer = null;

  const fresh = (e) =>
    Array.isArray(e?.c) &&
    now() - e.t <= (e.c.length ? FOUND_TTL : NOT_FOUND_TTL);
  const countriesOf = (id) => (fresh(cache[id]) ? cache[id].c : undefined);

  function saveSoon() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        writeJsonAtomic(cacheFile, cache);
        health.record("Lookup cache");
      } catch (e) {
        health.record("Lookup cache", e);
      }
    }, 1000);
    saveTimer.unref?.();
  }
  function setCodes(id, codes) {
    cache[id] = { c: codes, t: now() };
    saveSoon();
  }
  function finish(id) {
    inFlight.get(id)?.resolve();
    inFlight.delete(id);
  }
  function fail(id) {
    failedUntil.set(id, now() + RETRY_AFTER_MS);
    finish(id);
  }

  async function getJson(url, accept) {
    const res = await fetch(url, {
      headers: { Accept: accept, "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw Object.assign(new Error(`${new URL(url).host} ${res.status}`), {
        status: res.status,
      });
    }
    return res.json();
  }

  async function wikidata(ids) {
    const values = ids.map((id) => `"${id}"`).join(" ");
    const query = `SELECT ?sid ?c WHERE { VALUES ?sid { ${values} } ?item wdt:P1902 ?sid. OPTIONAL { ?item wdt:P27|wdt:P495 ?c } }`;
    const json = await getJson(
      `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`,
      "application/sparql-results+json",
    );
    const found = new Map();
    for (const b of json?.results?.bindings || []) {
      const codes = found.get(b.sid.value) || [];
      if (b.c) {
        const qid = b.c.value.split("/").pop();
        codes.push(QID_TO_CODE[qid] || qid);
      }
      found.set(b.sid.value, codes);
    }
    return found;
  }

  async function musicbrainz(id) {
    const url = `https://musicbrainz.org/ws/2/url?resource=${encodeURIComponent(`https://open.spotify.com/artist/${id}`)}&inc=artist-rels&fmt=json`;
    let json;
    try {
      json = await getJson(url, "application/json");
    } catch (e) {
      if (e.status !== 503) throw e;
      await sleep(mbBusyRetryMs);
      json = await getJson(url, "application/json");
    }
    return (json?.relations || [])
      .map((r) => r.artist?.country)
      .filter(Boolean);
  }

  async function runMusicBrainz() {
    if (mbRunning) return;
    mbRunning = true;
    try {
      while (mbQueue.length) {
        const urgent = mbQueue.findIndex((x) => x.urgent);
        const { id } = mbQueue.splice(urgent >= 0 ? urgent : 0, 1)[0];
        try {
          setCodes(id, await musicbrainz(id));
          health.record("MusicBrainz");
          finish(id);
        } catch (e) {
          health.record("MusicBrainz", e);
          log(`[lookup] MusicBrainz: ${e.message}`);
          fail(id);
        }
        if (mbQueue.length) await sleep(mbIntervalMs);
      }
    } finally {
      mbRunning = false;
    }
  }

  async function batch(ids) {
    let found;
    try {
      found = await wikidata(ids);
      health.record("Wikidata");
    } catch (e) {
      health.record("Wikidata", e);
      log(`[lookup] Wikidata: ${e.message}`);
      ids.forEach(fail);
      return;
    }
    for (const id of ids) {
      const codes = found.get(id) || [];
      if (codes.length) {
        setCodes(id, codes);
        finish(id);
      } else mbQueue.push({ id, urgent: !!inFlight.get(id)?.urgent });
    }
    runMusicBrainz().catch(() => {});
  }

  function lookup(ids, { urgent = false } = {}) {
    const promises = [];
    const todo = [];
    for (const id of new Set(ids)) {
      if (!ARTIST_ID.test(id || "") || countriesOf(id) !== undefined) continue;
      const job = inFlight.get(id);
      if (job) {
        if (urgent) {
          job.urgent = true;
          const queued = mbQueue.find((x) => x.id === id);
          if (queued) queued.urgent = true;
        }
        promises.push(job.promise);
        continue;
      }
      const until = failedUntil.get(id);
      if (until && until <= now()) failedUntil.delete(id);
      else if (until) continue;
      let resolve;
      const promise = new Promise((r) => (resolve = r));
      inFlight.set(id, { promise, resolve, urgent });
      promises.push(promise);
      todo.push(id);
    }
    for (let i = 0; i < todo.length; i += BATCH)
      batch(todo.slice(i, i + BATCH)).catch(() => {});
    return Promise.all(promises).then(() => {});
  }

  return {
    countriesOf,
    lookup,
    flush: () => writeJsonAtomic(cacheFile, cache),
  };
}

module.exports = { createLookup };
