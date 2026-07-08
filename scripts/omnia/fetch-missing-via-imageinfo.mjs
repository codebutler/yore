// Resolve + fetch the handful of referenced plates whose deterministic md5 URL
// 404s — these are Commons REDIRECTS (renamed files), so the real bytes live at
// a different path. imageinfo with redirects=1 follows the rename and returns
// the authoritative ORIGINAL url (no iiurlwidth → full resolution). Only runs on
// the small missing set, so API load is a couple of calls.
//
//   bun scripts/omnia/fetch-missing-via-imageinfo.mjs <dir:manifest> [<dir:manifest> …]

import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const OUT_DIR = "data/omnia-images";
const API = "https://commons.wikimedia.org/w/api.php";
const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  Accept: "*/*",
  "Accept-Language": "en-US,en;q=0.9",
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function loadManifest(path) {
  let raw = readFileSync(path);
  if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw);
  return JSON.parse(raw.toString("utf8"));
}

async function apiGet(params) {
  const url = `${API}?${new URLSearchParams({ action: "query", format: "json", maxlag: "5", ...params })}`;
  let wait = 2000;
  for (let attempt = 0; attempt < 6; attempt++) {
    await sleep(600);
    let res;
    try {
      res = await fetch(url, { headers: HEADERS });
    } catch {
      await sleep(wait);
      wait = Math.min(wait * 2, 30000);
      continue;
    }
    if (res.status === 429 || res.status === 503) {
      const ra = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 60000) : wait);
      wait = Math.min(wait * 2, 30000);
      continue;
    }
    const json = await res.json();
    if (json.error) {
      await sleep(wait);
      wait = Math.min(wait * 2, 30000);
      continue;
    }
    return json;
  }
  throw new Error("apiGet failed after retries");
}

// Resolve canonical files → original URL, following redirects. Returns Map(file → url).
async function resolveOriginals(files) {
  const out = new Map();
  for (let i = 0; i < files.length; i += 40) {
    const batch = files.slice(i, i + 40);
    const titles = batch.map((f) => `File:${f}`).join("|");
    const data = await apiGet({ prop: "imageinfo", iiprop: "url", redirects: "1", titles });
    const q = data.query ?? {};
    const alias = new Map();
    for (const n of q.normalized ?? []) alias.set(n.to, n.from);
    for (const r of q.redirects ?? []) alias.set(r.to, alias.get(r.from) ?? r.from);
    for (const page of Object.values(q.pages ?? {})) {
      const requested = (alias.get(page.title) ?? page.title).replace(/^File:/, "");
      const ii = page.imageinfo?.[0];
      if (ii) out.set(requested, ii.url);
    }
  }
  return out;
}

const sources = process.argv.slice(2).map((a) => {
  const i = a.indexOf(":");
  return { dir: a.slice(0, i), path: a.slice(i + 1) };
});

const stillMissing = [];
for (const { dir, path } of sources) {
  const entries = loadManifest(path);
  const missing = entries.filter((e) => !existsSync(`${OUT_DIR}/${dir}/${e.name}`));
  if (!missing.length) {
    console.log(`${dir}: nothing missing`);
    continue;
  }
  console.log(`${dir}: resolving ${missing.length} missing via imageinfo …`);
  const urlByFile = await resolveOriginals(missing.map((e) => e.file));
  mkdirSync(`${OUT_DIR}/${dir}`, { recursive: true });
  for (const e of missing) {
    const url = urlByFile.get(e.file) || urlByFile.get(e.file[0].toUpperCase() + e.file.slice(1));
    if (!url) {
      stillMissing.push(`${dir}/${e.name} (file=${e.file}) — no imageinfo (deleted?)`);
      continue;
    }
    try {
      const res = await fetch(url, { headers: HEADERS });
      if (!res.ok) {
        stillMissing.push(`${dir}/${e.name} — HTTP ${res.status} at ${url}`);
        continue;
      }
      writeFileSync(`${OUT_DIR}/${dir}/${e.name}`, new Uint8Array(await res.arrayBuffer()));
      console.log(`  ok: ${e.name}  ← ${url.split("/").pop()}`);
    } catch (err) {
      stillMissing.push(`${dir}/${e.name} — ${err.message}`);
    }
    await sleep(700);
  }
}

console.log(`\nstill missing: ${stillMissing.length}`);
for (const s of stillMissing) console.log(`  ${s}`);
