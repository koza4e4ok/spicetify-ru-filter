const fs = require("node:fs");
const path = require("node:path");

function readJson(file, fallback) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code === "ENOENT") return fallback;
    throw e;
  }
  try {
    return JSON.parse(raw);
  } catch {
    fs.renameSync(file, `${file}.corrupt-${Date.now()}`);
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  const tmp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.tmp`,
  );
  fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

module.exports = { readJson, writeJsonAtomic };
