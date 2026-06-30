// Build an aria2/wget URL list for the Omnia Images plates — meant to be run
// from a RESIDENTIAL connection (not CI / a cloud VPS), where Wikimedia does
// not rate-limit media downloads the way it throttles datacenter IPs.
//
// Why this exists: the disc-build CI fetches each plate from upload.wikimedia.org,
// but Wikimedia hard-throttles bulk media GETs from datacenter IPs (we measured
// ~74% HTTP 429 on the runner). The data is tiny (~160 MB), so the fast path is
// to download it ONCE from a home connection and commit/upload the result; CI
// then just packs it. This script does the Wikimedia-specific part — resolving
// the exact plate URLs — and hands the bulk download to a generic tool you run.
//
// It does NOT need the 45-min corpus ingest: it enumerates the two authoritative
// Commons categories directly (recursing subcategories) and resolves each file's
// download URL via the API, naming each output file the SAME way the article
// HTML references it (safeName) so the packed disc matches.
//
//   WIKIMEDIA_CONTACT="you@example.com" bun scripts/omnia/build-omnia-images-urllist.mjs
//   # then download (see the printed commands), e.g.:
//   aria2c -i data/omnia-images/urls.txt -d data/omnia-images \
//          -j4 -x1 -s1 --max-tries=5 --retry-wait=30 \
//          --user-agent="$UA" --auto-file-renaming=false --continue=true
//
// === DON'T GET BANNED ===
// Wikimedia's etiquette + policy, enforced here:
//   • A descriptive User-Agent with contact info is REQUIRED — a generic/empty
//     UA gets a hard 403 and looks like abuse. This script refuses to run unless
//     WIKIMEDIA_CONTACT is set, and bakes it into the UA for BOTH the API calls
//     and the printed download command.
//   • The API enumeration is paginated (500/page), serial, and sends maxlag=5
//     (back off when servers are busy) — a few dozen polite calls total.
//   • The printed download command is gentle on purpose: low concurrency
//     (-j4 -x1 = 4 files at a time, one connection each), retry-with-wait on
//     429, and resume (--continue). On a home connection this finishes in a
//     couple of minutes and stays well within any limit.
//   • Run it from HOME, not a cloud box. Datacenter IPs are the throttled class.

import { writeFileSync, mkdirSync } from "node:fs";
import { safeName, canonicalFile } from "./wiki-images.js";

const API = "https://commons.wikimedia.org/w/api.php";
const OUT_DIR = "data/omnia-images";

const contact = process.env.WIKIMEDIA_CONTACT;
if (!contact) {
  console.error(
    "Set WIKIMEDIA_CONTACT to an email or URL first — Wikimedia REQUIRES a\n" +
      "contact in the User-Agent (a generic UA is 403'd). Example:\n\n" +
      '  WIKIMEDIA_CONTACT="you@example.com" bun scripts/omnia/build-omnia-images-urllist.mjs\n',
  );
  process.exit(1);
}
const UA = `pc-omnia-images/1.0 (Omnia reference disc build; ${contact})`;

function arg(flag, dflt) {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}
const WIDTH = Number(arg("--width", "1024"));

// The two authoritative Commons category trees. `dir` is the on-disc section
// folder (must match the reader's section keys). `filter`, when set, keeps only
// matching canonical filenames (the anatomy articles only reference Gray<N>
// plates, so we skip unrelated media in that tree; EB1911 takes the whole set).
const SOURCES = [
  { dir: "encyclopedia", cat: "Category:Images from the 1911 Encyclopædia Britannica", filter: null },
  { dir: "anatomy", cat: "Category:Gray's Anatomy plates", filter: /^Gray\d+\.[a-z]+$/i },
];

async function apiGet(params) {
  const url = `${API}?${new URLSearchParams({ format: "json", maxlag: "5", ...params })}`;
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      const res = await fetch(url, { headers: { "User-Agent": UA } });
      if (res.status === 429 || res.status === 503) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.error) throw new Error(`API error: ${json.error.code}`);
      return json;
    } catch (e) {
      if (attempt === 4) throw e;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }
}

// Recursively enumerate a category tree. Returns Map(onDiscName → url), deduped.
// Files come WITH their rendition URL in one query (generator=categorymembers
// → prop=imageinfo); subcategories are collected and walked breadth-first.
async function enumerateCategory(rootCat, width, filter) {
  const out = new Map();
  const queue = [rootCat];
  const seen = new Set([rootCat]);
  let apiCalls = 0;
  while (queue.length) {
    const cat = queue.shift();
    // 1) files in this category, with their URLs (paginated)
    let cont = {};
    do {
      const data = await apiGet({
        generator: "categorymembers",
        gcmtitle: cat,
        gcmtype: "file",
        gcmlimit: "500",
        prop: "imageinfo",
        iiprop: "url",
        iiurlwidth: String(width),
        ...cont,
      });
      apiCalls++;
      for (const page of Object.values(data.query?.pages ?? {})) {
        const canonical = page.title.replace(/^File:/, "");
        if (filter && !filter.test(canonical)) continue;
        const name = safeName(canonicalFile(canonical));
        const ii = page.imageinfo?.[0];
        const url = ii?.thumburl || ii?.url;
        if (url && !out.has(name)) out.set(name, url);
      }
      cont = data.continue ?? {};
    } while (Object.keys(cont).length);
    // 2) subcategories → enqueue
    let scont = {};
    do {
      const data = await apiGet({
        list: "categorymembers",
        cmtitle: cat,
        cmtype: "subcat",
        cmlimit: "500",
        ...scont,
      });
      apiCalls++;
      for (const m of data.query?.categorymembers ?? []) {
        if (!seen.has(m.title)) {
          seen.add(m.title);
          queue.push(m.title);
        }
      }
      scont = data.continue ?? {};
    } while (Object.keys(scont).length);
    process.stdout.write(`\r  ${rootCat.slice(9, 40)}…: ${out.size} files, ${seen.size} cats, ${apiCalls} API calls …`);
  }
  process.stdout.write("\n");
  return out;
}

mkdirSync(OUT_DIR, { recursive: true });
const lines = [];
let total = 0;
for (const { dir, cat, filter } of SOURCES) {
  console.log(`Enumerating ${cat}`);
  const files = await enumerateCategory(cat, WIDTH, filter);
  for (const [name, url] of files) {
    // aria2 input-file format: URL on one line, options indented beneath it.
    lines.push(url, `  dir=${OUT_DIR}/${dir}`, `  out=${name}`);
  }
  total += files.size;
  console.log(`  → ${files.size} plates queued for ${dir}/`);
}

const listPath = `${OUT_DIR}/urls.txt`;
writeFileSync(listPath, lines.join("\n") + "\n");

console.log(`\nWrote ${total} URLs → ${listPath}\n`);
console.log("Now download them from a RESIDENTIAL connection (not a cloud VPS):\n");
console.log(`  aria2c -i ${listPath} -j4 -x1 -s1 --max-tries=5 --retry-wait=30 \\`);
console.log(`         --user-agent='${UA}' --auto-file-renaming=false --continue=true\n`);
console.log(
  "  (Use aria2 — the list uses aria2's input-file format, with each file's\n" +
    "   target dir/name on the indented lines beneath its URL.)\n",
);
console.log(
  "Then commit data/omnia-images/ (or upload it) so the disc build packs it\n" +
    "instead of re-crawling Commons. ~160 MB; a couple of minutes on home internet.",
);
