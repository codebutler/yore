// Offline ingest: 1911 Encyclopædia Britannica (11th ed.) → vendored JSON.
//
// Source: the full English Wikisource XML dump (human-transcribed,
// scan-backed proofread text — the cleanest complete corpus, with one
// wiki page per article = perfect article segmentation). We download the
// dump ONCE, stream-decompress it through bzcat, keep only pages under the
// `1911 Encyclopædia Britannica/` prefix, strip the EB1911 wiki templates,
// and emit sharded JSON plus a lightweight index.
//
// This is a BUILD-TIME script. It is the ONLY thing that touches the
// network; the app itself never fetches remotely (see CLAUDE.md). Run by
// hand and commit the output under data/omnia/.
//
//   bun scripts/omnia/ingest-eb1911.mjs download   # fetch the 3.37GB dump
//   bun scripts/omnia/ingest-eb1911.mjs build      # parse → sharded JSON
//   bun scripts/omnia/ingest-eb1911.mjs            # both
//
// Output:
//   data/omnia/_sources/enwikisource-pages-articles.xml.bz2  raw archive
//   data/omnia/encyclopedia/<bucket>.json   {id, title, html}[] per bucket
//   data/omnia/encyclopedia/index.json      {id, title, bucket}[]

import { mkdirSync, existsSync, createWriteStream, writeFileSync, statSync } from "node:fs";
import { spawn } from "node:child_process";
import { Readable } from "node:stream";

const DUMP_URL =
  "https://dumps.wikimedia.org/enwikisource/latest/enwikisource-latest-pages-articles.xml.bz2";
const PREFIX = "1911 Encyclopædia Britannica/";
const OUT_DIR = "data/omnia/encyclopedia";
const SRC_DIR = "data/omnia/_sources";
const DUMP = `${SRC_DIR}/enwikisource-pages-articles.xml.bz2`;

mkdirSync(OUT_DIR, { recursive: true });
mkdirSync(SRC_DIR, { recursive: true });

// ── download the dump once ───────────────────────────────────────────
async function download() {
  if (existsSync(DUMP) && statSync(DUMP).size > 1e9) {
    console.log(`dump already present (${(statSync(DUMP).size / 1e9).toFixed(2)} GB) — skipping`);
    return;
  }
  console.log(`downloading ${DUMP_URL} …`);
  const res = await fetch(DUMP_URL, {
    headers: { "User-Agent": "pc-omnia-ingest/1.0 (offline reference corpus build)" },
  });
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
  const total = Number(res.headers.get("content-length")) || 0;
  let got = 0;
  let lastPct = -1;
  const out = createWriteStream(DUMP);
  const reader = Readable.fromWeb(res.body);
  reader.on("data", (chunk) => {
    got += chunk.length;
    if (total) {
      const pct = Math.floor((got / total) * 100);
      if (pct !== lastPct) {
        lastPct = pct;
        process.stdout.write(`\rdownloading… ${pct}% (${(got / 1e9).toFixed(2)} GB)`);
      }
    }
  });
  await new Promise((resolve, reject) => {
    reader.pipe(out);
    out.on("finish", resolve);
    out.on("error", reject);
    reader.on("error", reject);
  });
  console.log(`\nsaved ${DUMP}`);
}

// ── wikitext → minimal readable HTML ─────────────────────────────────
// EB1911 leans on a few templates. We drop the navigation/boilerplate
// templates and keep the text-bearing ones, then convert common inline
// markup. Intentionally lossy-but-readable, not a full MediaWiki parser.
function stripTemplates(wt) {
  let out = "";
  for (let i = 0; i < wt.length; i++) {
    if (wt[i] === "{" && wt[i + 1] === "{") {
      let depth = 0;
      let j = i;
      for (; j < wt.length; j++) {
        if (wt[j] === "{" && wt[j + 1] === "{") {
          depth++;
          j++;
        } else if (wt[j] === "}" && wt[j + 1] === "}") {
          depth--;
          j++;
          if (depth === 0) break;
        }
      }
      const inner = wt.slice(i + 2, j - 1);
      const name = inner.split("|")[0].trim().toLowerCase();
      if (/^(sc|smallcaps|lang|nowrap)$/.test(name)) {
        const parts = inner.split("|");
        out += parts[parts.length - 1];
      }
      i = j - 1;
    } else {
      out += wt[i];
    }
  }
  return out;
}

function esc(t) {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function wikiToHtml(wt) {
  let s = stripTemplates(wt);
  s = s.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, (_m, t, l) => {
    if (/^(file|image|category):/i.test(t)) return "";
    return `<a data-xref="${esc(t.trim())}">${esc(l)}</a>`;
  });
  s = s.replace(/\[\[([^\]]+)\]\]/g, (_m, t) => {
    if (/^(file|image|category):/i.test(t)) return "";
    return `<a data-xref="${esc(t.trim())}">${esc(t)}</a>`;
  });
  s = s.replace(/'''([^']+)'''/g, "<strong>$1</strong>");
  s = s.replace(/''([^']+)''/g, "<em>$1</em>");
  s = s.replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, "");
  s = s.replace(/<ref[^>]*\/>/gi, "");
  const paras = s
    .split(/\n{2,}/)
    .map((p) => p.replace(/\n/g, " ").trim())
    .filter(Boolean);
  return paras.map((p) => `<p>${p}</p>`).join("\n");
}

function articleTitle(full) {
  return full.startsWith(PREFIX) ? full.slice(PREFIX.length) : full;
}
function isStructural(t) {
  return /^(Volume|Index|Classified|Preface|Initials|Contributors|Maps|Errata|List of|Notice)/i.test(t);
}
function bucketOf(t) {
  const c = t[0]?.toLowerCase() ?? "_";
  if (c >= "a" && c <= "z") {
    const c2 = (t[1] ?? "").toLowerCase();
    return c2 >= "a" && c2 <= "z" ? c + c2 : c + "_";
  }
  return "_misc";
}
function slug(t) {
  return t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

// ── stream-parse the dump: extract <page> blocks, filter the prefix ──
async function build() {
  if (!existsSync(DUMP)) {
    console.error(`no ${DUMP} — run the download first`);
    process.exit(1);
  }
  const buckets = new Map();
  const index = [];
  const seenIds = new Set();
  let kept = 0;
  let scanned = 0;

  const bz = spawn("bzcat", [DUMP]);
  bz.on("error", (e) => {
    console.error("bzcat failed:", e);
    process.exit(1);
  });

  let buf = "";
  await new Promise((resolve, reject) => {
    bz.stdout.setEncoding("utf8");
    bz.stdout.on("data", (chunk) => {
      buf += chunk;
      // Process whole <page>…</page> blocks; keep the tail for the next chunk.
      let end;
      while ((end = buf.indexOf("</page>")) !== -1) {
        const start = buf.lastIndexOf("<page>", end);
        if (start === -1) {
          buf = buf.slice(end + 7);
          continue;
        }
        const block = buf.slice(start, end + 7);
        buf = buf.slice(end + 7);
        scanned++;
        if (scanned % 200000 === 0)
          process.stdout.write(`\rscanned ${scanned} pages, kept ${kept}…`);

        const tm = block.match(/<title>([^<]*)<\/title>/);
        if (!tm) continue;
        const title = tm[1];
        if (!title.startsWith(PREFIX)) continue;

        const art = articleTitle(title);
        if (isStructural(art) || art.includes("/")) continue;
        const txtm = block.match(/<text[^>]*>([\s\S]*?)<\/text>/);
        if (!txtm) continue;
        // unescape XML entities in the wikitext payload
        const wt = txtm[1]
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&amp;/g, "&");
        const html = wikiToHtml(wt);
        if (!html) continue;

        let id = slug(art);
        if (!id) continue;
        if (seenIds.has(id)) id = `${id}-${kept}`;
        seenIds.add(id);
        const bucket = bucketOf(art);
        if (!buckets.has(bucket)) buckets.set(bucket, []);
        buckets.get(bucket).push({ id, title: art, html });
        index.push({ id, title: art, bucket });
        kept++;
      }
      // Guard against unbounded buffer growth if no </page> for a long span.
      if (buf.length > 50_000_000) buf = buf.slice(-1_000_000);
    });
    bz.stdout.on("end", resolve);
    bz.stdout.on("error", reject);
  });

  for (const [bucket, arr] of buckets) {
    arr.sort((a, b) => a.title.localeCompare(b.title));
    writeFileSync(`${OUT_DIR}/${bucket}.json`, JSON.stringify(arr));
  }
  index.sort((a, b) => a.title.localeCompare(b.title));
  writeFileSync(`${OUT_DIR}/index.json`, JSON.stringify(index));
  console.log(
    `\nbuilt ${kept} articles across ${buckets.size} buckets (scanned ${scanned} pages) → ${OUT_DIR}`,
  );
}

const mode = process.argv[2] ?? "all";
if (mode === "download" || mode === "all") await download();
if (mode === "build" || mode === "all") await build();
