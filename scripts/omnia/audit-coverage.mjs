// Coverage audit: for a random sample of articles, compare the plates the LIVE
// source page (Wikisource) actually displays against (a) what our corpus
// recorded (data-omnia-img) and (b) what's on the images disc. Catches
// extraction misses (source shows a plate our ingest dropped) and download gaps.
//
//   bun scripts/omnia/audit-coverage.mjs <extractedCorpusDir> <wikisourcePrefix> <diskDir> [sampleN]
//   e.g. bun scripts/omnia/audit-coverage.mjs \
//          .verify/enc_x "1911 Encyclopædia Britannica/" data/omnia-images/encyclopedia 15

import { z } from "zod";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { safeName, canonicalFile } from "./wiki-images.js";

const args = process.argv.slice(2);
const dir = args.at(0),
  prefix = args.at(1),
  diskDir = args.at(2),
  sampleN = args.at(3) ?? "15";
if (!dir || prefix === undefined || !diskDir)
  throw new Error("Usage: audit-coverage <corpus> <prefix> <disk> [sample count]");
const articleSchema = z.object({ title: z.string(), id: z.string(), html: z.string().nullish() });
const corpusSchema = z.union([z.array(articleSchema), z.record(z.string(), articleSchema)]);
const pageSchema = z.object({
  parse: z.object({ text: z.object({ "*": z.string().nullish() }).nullish() }).nullish(),
});
const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
/** @param {number} ms */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** @param {string} p */
function load(p) {
  let raw = readFileSync(p);
  if (raw[0] === 0x1f && raw[1] === 0x8b) raw = gunzipSync(raw);
  return corpusSchema.parse(JSON.parse(raw.toString("utf8")));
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
  `corpus: ${String(articles.length)} articles, ${String(withImgs.length)} with plates. Sampling ${sampleN}…\n`,
);

// Deterministic-ish spread sample across the image-bearing articles.
const step = Math.max(1, Math.floor(withImgs.length / Number(sampleN)));
const sample = [];
for (let i = 0; i < withImgs.length && sample.length < Number(sampleN); i += step)
  sample.push(withImgs[i]);

/** @param {string} title @param {string} wikiPrefix */
async function livePlates(title, wikiPrefix) {
  const page = encodeURIComponent(wikiPrefix + title);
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
    const parsed = pageSchema.safeParse(await res.json());
    if (!parsed.success) return null;
    const j = parsed.data;
    const t = j.parse?.text?.["*"];
    if (!t) return null; // missing page / redirect
    /** @type {Set<string>} */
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
  const live = await livePlates(a.title, prefix);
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
    `  ${flag} ${a.title}: source=${String(live.size)} recorded=${String(a.refs.size)} onDisk=${String(live.size - missDisk.length)}` +
      (missRef.length ? ` · NOT recorded: ${missRef.slice(0, 4).join(", ")}` : "") +
      (missDisk.length ? ` · NOT on disk: ${missDisk.slice(0, 4).join(", ")}` : ""),
  );
}
console.log(
  `\naudited ${String(audited)} articles · ${String(totSrc)} source plates · ` +
    `${String(totMissRef)} not recorded by ingest · ${String(totMissDisk)} not on disk`,
);
console.log(
  totMissRef === 0 && totMissDisk === 0
    ? "→ sample is 100%: every plate the live source shows is recorded AND on disk."
    : "→ discrepancies found (see ⚠ rows above).",
);
