const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
  textVerdict,
  genreCodes,
  base62ToHex,
  hexToBase62,
  isRussianByCountries,
  idFromUri,
  evaluateTrack,
  mergeLists,
  listsFromLegacy,
  listSets,
} = require("./ruFilter.js");

test("textVerdict flags Russian-only letters", () => {
  assert.equal(textVerdict("Мы были молоды"), "ru");
  assert.equal(textVerdict("Ещё раз"), "ru");
  assert.equal(textVerdict("Это любовь"), "ru");
});

test("textVerdict flags common Russian words without ы/э/ё", () => {
  assert.equal(textVerdict("Только ты"), "ru");
  assert.equal(textVerdict("Девочка, танцуй"), "ru");
  assert.equal(textVerdict("Сердце"), "ru");
});

test("textVerdict treats Ukrainian and other Cyrillic languages as non-Russian", () => {
  assert.equal(textVerdict("Стефанія"), "non-ru");
  assert.equal(textVerdict("Їжачок"), "non-ru");
  assert.equal(textVerdict("Ґанок"), "non-ru");
  assert.equal(textVerdict("Купалінка, ў лесе"), "non-ru");
  assert.equal(textVerdict("Қазақстан"), "non-ru");
  assert.equal(textVerdict("Мені тебе мало, ти мій світ"), "non-ru");
});

test("textVerdict is neutral on ambiguous, Bulgarian, Serbian and Latin text", () => {
  assert.equal(textVerdict("Мама"), null);
  assert.equal(textVerdict("Обійми"), "non-ru");
  assert.equal(textVerdict("Ти"), null);
  assert.equal(textVerdict("Как си, сърце"), null);
  assert.equal(textVerdict("Где си, лето"), null);
  assert.equal(textVerdict("Get Lucky"), null);
  assert.equal(textVerdict(""), null);
  assert.equal(textVerdict(undefined), null);
});

test("isRussianByCountries", () => {
  assert.equal(isRussianByCountries(["RU"]), true);
  assert.equal(isRussianByCountries(["Q30", "RU"]), true);
  assert.equal(isRussianByCountries(["RU", "UA"]), false);
  assert.equal(isRussianByCountries(["UA"]), false);
  assert.equal(isRussianByCountries([]), false);
});

test("idFromUri handles URIs and hrefs", () => {
  assert.equal(
    idFromUri("spotify:artist:4tZwfgrHOc3mvqYlEYSvVi"),
    "4tZwfgrHOc3mvqYlEYSvVi",
  );
  assert.equal(
    idFromUri("/artist/4tZwfgrHOc3mvqYlEYSvVi"),
    "4tZwfgrHOc3mvqYlEYSvVi",
  );
  assert.equal(idFromUri("spotify:track:abc"), null);
  assert.equal(idFromUri(null), null);
});

const ctx = (over = {}) => ({
  blocked: new Set(),
  allowed: new Set(),
  countriesOf: () => [],
  useText: true,
  useCountry: true,
  ...over,
});

test("evaluateTrack: allowlist wins over everything", () => {
  const t = { title: "Мы", artists: [{ id: "a", name: "X" }] };
  assert.equal(
    evaluateTrack(t, ctx({ allowed: new Set(["a"]), blocked: new Set(["a"]) }))
      .verdict,
    "allowed",
  );
});

test("evaluateTrack: manual block", () => {
  const t = { title: "Hello", artists: [{ id: "a", name: "X" }] };
  const r = evaluateTrack(t, ctx({ blocked: new Set(["a"]) }));
  assert.deepEqual(r, {
    verdict: "blocked",
    reason: "blocked artist",
    artist: "X",
  });
});

test("evaluateTrack: Russian country of any artist blocks", () => {
  const t = {
    title: "Hello",
    artists: [
      { id: "ua", name: "U" },
      { id: "ru", name: "R" },
    ],
  };
  const r = evaluateTrack(
    t,
    ctx({ countriesOf: (id) => (id === "ru" ? ["RU"] : ["UA"]) }),
  );
  assert.equal(r.verdict, "blocked");
  assert.equal(r.artist, "R");
});

test("evaluateTrack: unknown country is pending unless text decides", () => {
  const unknown = ctx({ countriesOf: () => undefined });
  assert.equal(
    evaluateTrack(
      { title: "Hello", artists: [{ id: "a", name: "X" }] },
      unknown,
    ).verdict,
    "pending",
  );
  assert.equal(
    evaluateTrack(
      { title: "Только ты", artists: [{ id: "a", name: "X" }] },
      unknown,
    ).verdict,
    "blocked",
  );
});

test("evaluateTrack: Ukrainian title protects from name/album text rules", () => {
  const t = {
    title: "Мрії",
    album: "Это всё",
    artists: [{ id: "a", name: "Сэм" }],
  };
  assert.equal(evaluateTrack(t, ctx()).verdict, "allowed");
});

test("evaluateTrack: neutral title falls back to artist name and album", () => {
  assert.equal(
    evaluateTrack(
      { title: "Intro", artists: [{ id: "a", name: "Сэм" }] },
      ctx(),
    ).reason,
    "Russian artist name",
  );
  assert.equal(
    evaluateTrack(
      { title: "Intro", album: "Ночь", artists: [{ id: "a", name: "X" }] },
      ctx(),
    ).reason,
    "Russian album title",
  );
});

test("evaluateTrack: switches respect settings", () => {
  const t = { title: "Только ты", artists: [{ id: "a", name: "X" }] };
  assert.equal(evaluateTrack(t, ctx({ useText: false })).verdict, "allowed");
  const c = ctx({
    useCountry: false,
    useText: false,
    countriesOf: () => ["RU"],
  });
  assert.equal(
    evaluateTrack({ title: "Hi", artists: [{ id: "a", name: "X" }] }, c)
      .verdict,
    "allowed",
  );
});

test("evaluateTrack: local files without artist ids use text only", () => {
  assert.equal(
    evaluateTrack(
      { title: "Звезда", artists: [{ id: null, name: "Кино" }] },
      ctx(),
    ).verdict,
    "allowed",
  );
  assert.equal(
    evaluateTrack({ title: "Ты", artists: [{ id: null, name: "Y" }] }, ctx())
      .verdict,
    "blocked",
  );
});

test("genreCodes maps Spotify genre tags", () => {
  assert.deepEqual(genreCodes(["russian pop", "russian hip hop"]), ["RU-G"]);
  assert.deepEqual(genreCodes(["russian trap", "ukrainian pop"]), [
    "RU-G",
    "UA-G",
  ]);
  assert.deepEqual(genreCodes(["ukrainian indie"]), ["UA-G"]);
  assert.deepEqual(genreCodes(["pop", "dance pop", "belarusian rock"]), []);
  assert.deepEqual(genreCodes([]), []);
  assert.deepEqual(genreCodes(undefined), []);
});

test("isRussianByCountries combines genre and country codes", () => {
  assert.equal(isRussianByCountries(["RU-G"]), true);
  assert.equal(isRussianByCountries(["RU-G", "UA-G"]), false);
  assert.equal(isRussianByCountries(["RU-G", "UA"]), false);
  assert.equal(isRussianByCountries(["RU", "UA-G"]), false);
});

test("evaluateTrack: Russian genre blocks a Latin-named artist", () => {
  const t = { title: "ELLA", artists: [{ id: "sf", name: "SUPERFRESH" }] };
  const r = evaluateTrack(t, ctx({ countriesOf: () => ["RU-G"] }));
  assert.deepEqual(r, {
    verdict: "blocked",
    reason: "Russian genre",
    artist: "SUPERFRESH",
  });
  const both = evaluateTrack(t, ctx({ countriesOf: () => ["RU", "RU-G"] }));
  assert.equal(both.reason, "Russian artist");
});

test("base62ToHex / hexToBase62 round-trip Spotify ids", () => {
  for (const id of [
    "4uLU6hMCjMI75M1A2tKUQC",
    "0xRXCcSX89eobfrshSVdyu",
    "7ouMYWpwJ422jRcDASZB7P",
  ]) {
    const hex = base62ToHex(id);
    assert.match(hex, /^[0-9a-f]{32}$/);
    assert.equal(hexToBase62(hex), id);
  }
  assert.equal(base62ToHex("0000000000000000000001"), "0".repeat(31) + "1");
  assert.equal(hexToBase62("0".repeat(31) + "1"), "0000000000000000000001");
});

test("mergeLists keeps the newer change per artist", () => {
  const a = {
    x: { state: "blocked", name: "X", t: 5 },
    y: { state: "allowed", name: "Y", t: 9 },
  };
  const b = {
    x: { state: "auto", name: "X", t: 7 },
    y: { state: "blocked", name: "Y", t: 3 },
    z: { state: "blocked", name: "Z", t: 1 },
  };
  assert.deepEqual(mergeLists(a, b), { x: b.x, y: a.y, z: b.z });
  assert.deepEqual(mergeLists(a, {}), a);
  assert.deepEqual(mergeLists(a, { x: { ...b.x, t: 5 } }).x, a.x);
});

test("listsFromLegacy converts old arrays with t = 0", () => {
  assert.deepEqual(listsFromLegacy(["b1"], ["a1"], { b1: "Band" }), {
    b1: { state: "blocked", name: "Band", t: 0 },
    a1: { state: "allowed", name: "", t: 0 },
  });
});

test("listSets ignores auto entries", () => {
  const { blocked, allowed } = listSets({
    b: { state: "blocked", name: "", t: 1 },
    a: { state: "allowed", name: "", t: 1 },
    r: { state: "auto", name: "", t: 2 },
  });
  assert.deepEqual([...blocked], ["b"]);
  assert.deepEqual([...allowed], ["a"]);
});
