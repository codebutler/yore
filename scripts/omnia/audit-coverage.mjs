// Coverage audit: for a random sample of articles, compare the plates the LIVE
// source page (Wikisource) actually displays against (a) what our corpus
// recorded (data-omnia-img) and (b) what's on the images disc. Catches
// extraction misses (source shows a plate our ingest dropped) and download gaps.
//
//   bun scripts/omnia/audit-coverage.mjs <extractedCorpusDir> <wikisourcePrefix> <diskDir> [sampleN]
//   e.g. bun scripts/omnia/audit-coverage.mjs \
//          .verify/enc_x "1911 Encyclopædia Britannica/" data/omnia-images/encyclopedia 15

import { readFileSync, existsSync, readdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { safeName, canonicalFile } from "./wiki-images.js";

const [dir, prefix, diskDir, sampleN = "15"] = process.argv.slice(2);
const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function load(p) {
  let raw = readFileSync(p);
  if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw);
  return JSON.parse(raw.toString("utf8"));
}

// Build article list: { title, refs:Set(safeName) } from the corpus shards.
const articles = [];
for (const f of readdirSync(dir)) {
  if (!f.endsWith(".json") || f === "_images.json" || f === "index.json") continue;
  const d = load(`${dir}/${f}`);
  const arr = Array.isArray(d) ? d : Object.values(d);
  for (const a of arr) {
    const refs = new Set(
      [...(a.html || "").matchAll(/data-omnia-img="([^"]+)"/g)].map((m) => m[1]),
    );
    articles.push({ title: a.title, id: a.id, refs });
  }
}
const withImgs = articles.filter((a) => a.refs.size > 0);
console.log(
  `corpus: ${articles.length} articles, ${withImgs.length} with plates. Sampling ${sampleN}…\n`,
);

// Deterministic-ish spread sample across the image-bearing articles.
const step = Math.max(1, Math.floor(withImgs.length / Number(sampleN)));
const sample = [];
for (let i = 0; i < withImgs.length && sample.length < Number(sampleN); i += step)
  sample.push(withImgs[i]);

async function livePlates(title) {
  const page = encodeURIComponent(prefix + title);
  const url = `https://en.wikisource.org/w/api.php?action=parse&format=json&prop=text&page=${page}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    await sleep(700);
    let res;
    try {
      res = await fetch(url, { headers: { "User-Agent": UA } });
    } catch {
      await sleep(3000);
      continue;
    }
    if (res.status === 429 || res.status === 503) {
      const ra = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 60000) : 5000);
      continue;
    }
    const j = await res.json();
    const t = j?.parse?.text?.["*"];
    if (!t) return null; // missing page / redirect
    const files = new Set();
    for (const m of t.matchAll(
      /\/wikipedia\/commons\/(?:thumb\/)?[0-9a-f]\/[0-9a-f]{2}\/([^/"?]+)/g,
    )) {
      let name = decodeURIComponent(m[1]);
      if (
        /logo|wikisource|seal|PD-|button|icon|Padlock|Speaker|Commons-|Ambox|Wikimedia/i.test(name)
      )
        continue;
      // The DjVu scan-source index (…Volume N.djvu) is not a plate — MediaWiki
      // renders a page thumbnail whose URL matches the plate pattern; skip it.
      if (/\.djvu$/i.test(name)) continue;
      files.add(safeName(canonicalFile(name)));
    }
    return files;
  }
  return null;
}

let totSrc = 0,
  totMissRef = 0,
  totMissDisk = 0,
  audited = 0;
for (const a of sample) {
  const live = await livePlates(a.title);
  if (live === null) {
    console.log(`  ? ${a.title} — source page not fetchable (redirect/missing); skipped`);
    continue;
  }
  audited++;
  const missRef = [...live].filter((n) => !a.refs.has(n)); // source shows, we didn't record
  const missDisk = [...live].filter((n) => !existsSync(`${diskDir}/${n}`)); // source shows, not on disk
  totSrc += live.size;
  totMissRef += missRef.length;
  totMissDisk += missDisk.length;
  const flag = missRef.length || missDisk.length ? "⚠" : "✓";
  console.log(
    `  ${flag} ${a.title}: source=${live.size} recorded=${a.refs.size} onDisk=${live.size - missDisk.length}` +
      (missRef.length ? ` · NOT recorded: ${missRef.slice(0, 4).join(", ")}` : "") +
      (missDisk.length ? ` · NOT on disk: ${missDisk.slice(0, 4).join(", ")}` : ""),
  );
}
console.log(
  `\naudited ${audited} articles · ${totSrc} source plates · ` +
    `${totMissRef} not recorded by ingest · ${totMissDisk} not on disk`,
);
console.log(
  totMissRef === 0 && totMissDisk === 0
    ? "→ sample is 100%: every plate the live source shows is recorded AND on disk."
    : "→ discrepancies found (see ⚠ rows above).",
);
