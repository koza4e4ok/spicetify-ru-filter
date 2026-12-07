const { mergeLists, listSets } = require("../ruFilter.js");
const { readJson, writeJsonAtomic } = require("./files.js");

const STATES = new Set(["blocked", "allowed", "auto"]);
const ARTIST_ID = /^[A-Za-z0-9]{22}$/;
const MAX_ENTRIES = 20000;

// Drops malformed entries so a bad sync request can't corrupt the lists.
function sanitize(input) {
  const out = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return out;
  for (const [id, e] of Object.entries(input)) {
    if (!ARTIST_ID.test(id) || !e || !STATES.has(e.state)) continue;
    if (typeof e.t !== "number" || !Number.isFinite(e.t)) continue;
    out[id] = {
      state: e.state,
      name: typeof e.name === "string" ? e.name.slice(0, 200) : "",
      t: e.t,
    };
  }
  return out;
}

function createListStore(file, now = Date.now, maxEntries = MAX_ENTRIES) {
  let lists = sanitize(readJson(file, {}));
  return {
    all: () => lists,
    get: (id) => lists[id],
    sets: () => listSets(lists),
    set(id, state, name) {
      const next = { ...lists, [id]: { state, name: name || "", t: now() } };
      writeJsonAtomic(file, next);
      lists = next;
    },
    merge(incoming) {
      const clean = sanitize(incoming);
      let room = maxEntries - Object.keys(lists).length;
      for (const id of Object.keys(clean))
        if (!lists[id] && room-- <= 0) delete clean[id];
      const merged = mergeLists(lists, clean);
      const changed = JSON.stringify(merged) !== JSON.stringify(lists);
      if (changed) writeJsonAtomic(file, merged);
      lists = merged;
      return changed;
    },
  };
}

module.exports = { createListStore, sanitize };
