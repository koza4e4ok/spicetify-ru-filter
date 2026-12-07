const { mergeLists, listSets } = require("../ruFilter.js");
const { readJson, writeJsonAtomic } = require("./files.js");

const STATES = new Set(["blocked", "allowed", "auto"]);
const ARTIST_ID = /^[A-Za-z0-9]{22}$/;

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

function createListStore(file, now = Date.now) {
  let lists = sanitize(readJson(file, {}));
  const persist = () => writeJsonAtomic(file, lists);
  return {
    all: () => lists,
    get: (id) => lists[id],
    sets: () => listSets(lists),
    set(id, state, name) {
      lists = { ...lists, [id]: { state, name: name || "", t: now() } };
      persist();
    },
    merge(incoming) {
      const merged = mergeLists(lists, sanitize(incoming));
      const changed = JSON.stringify(merged) !== JSON.stringify(lists);
      lists = merged;
      if (changed) persist();
      return changed;
    },
  };
}

module.exports = { createListStore, sanitize };
