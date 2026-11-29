// Resolve + fetch the referenced plates whose deterministic md5 URL 404'd (or
// were still throttled) in the paced pass — 404s are Commons REDIRECTS (renamed
// files), so the real bytes live at a different path. imageinfo with
// redirects=1 follows the rename and returns the authoritative ORIGINAL url
// (no iiurlwidth → full resolution). Normally only runs on the small missing
// set, so API load is a couple of calls.
//
// Runs LAST in the paced pipeline (urllist-from-manifest → fetch-images-paced
// → this), so it also writes the per-section `_manifest.json` coverage summary
// the omnia-disc.yml gate reads: { referenced, cached, fetched, missing,
// errors }. `missing` = confirmed not on Commons (doesn't block the gate);
// `errors` = transient/throttled/unresolved (blocks — re-run to resume).
// Always exits 0 so the workflow reaches the gate and the cache saves progress.
//
//   bun scripts/omnia/fetch-missing-via-imageinfo.mjs <dir:manifest> [<dir:manifest> …]

import { imageReferences, imageInfoResponse } from "./fetch-commons-images.js";
import { readFileSync, writeFileSync, existsSync, mkdirSync, statSync } from "node:fs";
import { gunzipSync } from "node:zlib";

const OUT_DIR = "data/omnia-images";
const API = "https://commons.wikimedia.org/w/api.php";
const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
  Accept: "*/*",
  "Accept-Language": "en-US,en;q=0.9",
};
/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// A plain request, the way Wikimedia's User-Agent policy asks for: an honest
// tool name and no browser-imitating headers or tracking query. A few plates
// were refused (HTTP 429) on every run with the browser-like headers while a
// plain request for the same file was served at once.
const PLAIN_HEADERS = { "User-Agent": "YoreOmniaBuilder/1.0 (https://yore.computer)" };

/**
 * Fetch one original. The browser-like request first; if it is refused for
 * any reason but 404, plain requests without the query string, up to three,
 * honouring Retry-After (capped at 30 s).
 * @param {string} url
 * @returns {Promise<Response>}
 */
async function fetchOriginal(url) {
  let res = await fetch(url, { headers: HEADERS });
  if (res.ok || res.status === 404) return res;
  const bare = url.split("?")[0] ?? url;
  let wait = 5000;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ra = Number(res.headers.get("retry-after"));
    await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 30) * 1000 : wait);
    wait = Math.min(wait * 2, 30000);
    res = await fetch(bare, { headers: PLAIN_HEADERS });
    if (res.ok || res.status === 404) return res;
  }
  return res;
}

/** @param {string} path */
function loadManifest(path) {
  let raw = readFileSync(path);
  if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw);
  return imageReferences.parse(JSON.parse(raw.toString("utf8")));
}

// One API query. Returns the parsed JSON, or null after exhausting retries —
// callers count the batch as errors instead of crashing the pipeline (a crash
// would skip the manifest write and the workflow's coverage gate).
/** @param {Record<string,string>} params */
async function apiGet(params) {
  const url = `${API}?${new URLSearchParams({ action: "query", format: "json", maxlag: "5", ...params }).toString()}`;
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
    const parsed = imageInfoResponse.safeParse(await res.json());
    if (!parsed.success || parsed.data.error) {
      await sleep(wait);
      wait = Math.min(wait * 2, 30000);
      continue;
    }
    return parsed.data;
  }
  return null;
}

// Resolve canonical files → original URL, following redirects. Returns
// { urls: Map(file → url), unresolved: Set(file) } — `unresolved` holds files
// whose batch query failed outright (transient), as opposed to files the API
// answered for but reported no page (genuinely absent → not in either).
/** @param {string[]} files */
async function resolveOriginals(files) {
  /** @type {Map<string,string>} */
  const urls = new Map();
  /** @type {Set<string>} */
  const unresolved = new Set();
  for (let i = 0; i < files.length; i += 40) {
    const batch = files.slice(i, i + 40);
    const titles = batch.map((f) => `File:${f}`).join("|");
    const data = await apiGet({ prop: "imageinfo", iiprop: "url", redirects: "1", titles });
    if (!data) {
      for (const f of batch) unresolved.add(f);
      continue;
    }
    const q = data.query ?? {};
    /** @type {Map<string,string>} */
    const alias = new Map();
    for (const n of q.normalized ?? []) alias.set(n.to, n.from);
    for (const r of q.redirects ?? []) alias.set(r.to, alias.get(r.from) ?? r.from);
    for (const page of Object.values(q.pages ?? {})) {
      const requested = (alias.get(page.title) ?? page.title).replace(/^File:/, "");
      const ii = page.imageinfo?.at(0);
      if (ii) urls.set(requested, ii.url);
    }
  }
  return { urls, unresolved };
}

const sources = process.argv.slice(2).map((a) => {
  const i = a.indexOf(":");
  return { dir: a.slice(0, i), path: a.slice(i + 1) };
});

const stillMissing = [];
for (const { dir, path } of sources) {
  const entries = loadManifest(path);
  // Same present-check as fetch-images-paced's skip: a zero-byte file is a
  // failed write, not coverage.
  /** @param {string} p */
  const have = (p) => existsSync(p) && statSync(p).size > 0;
  const absent = entries.filter((e) => !have(`${OUT_DIR}/${dir}/${e.name}`));
  const cached = entries.length - absent.length;
  let fetched = 0;
  let missing = 0; // confirmed not on Commons — fine, doesn't block the gate
  let errors = 0; // transient (throttled / unresolved / network) — blocks

  if (absent.length) {
    console.log(`${dir}: resolving ${String(absent.length)} missing via imageinfo …`);
    const { urls, unresolved } = await resolveOriginals(absent.map((e) => e.file));
    mkdirSync(`${OUT_DIR}/${dir}`, { recursive: true });
    for (const e of absent) {
      if (unresolved.has(e.file)) {
        errors++;
        stillMissing.push(`${dir}/${e.name} — imageinfo query failed (throttled?)`);
        continue;
      }
      const url = urls.get(e.file) || urls.get(e.file[0].toUpperCase() + e.file.slice(1));
      if (!url) {
        missing++;
        stillMissing.push(`${dir}/${e.name} (file=${e.file}) — no imageinfo (deleted?)`);
        continue;
      }
      try {
        const res = await fetchOriginal(url);
        if (res.status === 404) {
          // The API's own authoritative URL 404s — the file is gone, not throttled.
          missing++;
          stillMissing.push(`${dir}/${e.name} — 404 at resolved ${url}`);
        } else if (!res.ok) {
          errors++;
          stillMissing.push(`${dir}/${e.name} — HTTP ${String(res.status)} at ${url}`);
        } else {
          writeFileSync(`${OUT_DIR}/${dir}/${e.name}`, new Uint8Array(await res.arrayBuffer()));
          fetched++;
          console.log(`  ok: ${e.name}  ← ${url.split("/").at(-1) ?? ""}`);
        }
      } catch (err) {
        errors++;
        stillMissing.push(`${dir}/${e.name} — ${err instanceof Error ? err.message : String(err)}`);
      }
      await sleep(700);
    }
  }

  const summary = { referenced: entries.length, cached, fetched, missing, errors };
  writeFileSync(`${OUT_DIR}/${dir}/_manifest.json`, JSON.stringify(summary, null, 2) + "\n");
  console.log(
    `${dir}: ${String(cached + fetched)}/${String(entries.length)} on disk (${String(fetched)} fetched here), ` +
      `${String(missing)} missing, ${String(errors)} errors → ${OUT_DIR}/${dir}/_manifest.json`,
  );
}

console.log(`\nstill missing: ${String(stillMissing.length)}`);
for (const s of stillMissing) console.log(`  ${s}`);
