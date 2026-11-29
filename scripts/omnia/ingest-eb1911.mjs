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
import { extractFigures } from "./wiki-images.js";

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
  if (!res.ok || !res.body) throw new Error(`HTTP ${String(res.status)}`);
  const total = Number(res.headers.get("content-length")) || 0;
  let got = 0;
  let lastPct = -1;
  const out = createWriteStream(DUMP);
  const reader = Readable.fromWeb(res.body);
  reader.on(
    "data",
    /** @param {Buffer} chunk */ (chunk) => {
      got += chunk.length;
      if (total) {
        const pct = Math.floor((got / total) * 100);
        if (pct !== lastPct) {
          lastPct = pct;
          process.stdout.write(`\rdownloading… ${String(pct)}% (${(got / 1e9).toFixed(2)} GB)`);
        }
      }
    },
  );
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
/** @param {string} wt */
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
        out += parts.at(-1) ?? "";
      }
      i = j - 1;
    } else {
      out += wt.charAt(i);
    }
  }
  return out;
}

/** @param {string} t */ function esc(t) {
  return t
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** @param {string} wt @param {(ref:{file:string,name:string})=>void} collect */
function wikiToHtml(wt, collect) {
  let s = wt;
  s = s.replace(/<!--[\s\S]*?-->/g, ""); // HTML comments
  // Pull [[File:…]]/[[Image:…]] plates out into <figure> markup FIRST — via the
  // wikitext tokenizer (extractFigures), which lifts plates out of any {{…}} /
  // {| … |} / <gallery> wrapper. This MUST run before the table/template strips
  // below (and before the generic [[…]] link regexes) — otherwise a plate
  // nested in a {{center|…}} template or a table is deleted with its wrapper,
  // which silently dropped ~20% of EB1911 plates (measured vs live Wikisource).
  s = extractFigures(s, collect);
  s = s.replace(/\{\|[\s\S]*?\|\}/g, ""); // remaining (plate-less) wiki tables
  s = stripTemplates(s); // remaining (plate-less) templates
  // Residual ProofreadPage / section tags and magic words.
  s = s.replace(/<\/?pages\b[^>]*>/gi, "");
  s = s.replace(/<section\s+(?:begin|end)\s*=\s*"?[^"/>]+"?\s*\/>/gi, "");
  s = s.replace(/__[A-Z]+__/g, "");
  s = s.replace(
    /\[\[([^\]|]+)\|([^\]]+)\]\]/g,
    /** @param {string} _m @param {string} t @param {string} l */ (_m, t, l) => {
      if (/^(file|image|category):/i.test(t)) return "";
      return `<a data-xref="${esc(t.trim())}">${esc(l)}</a>`;
    },
  );
  s = s.replace(
    /\[\[([^\]]+)\]\]/g,
    /** @param {string} t */ (_m, t) => {
      if (/^(file|image|category):/i.test(t)) return "";
      return `<a data-xref="${esc(t.trim())}">${esc(t)}</a>`;
    },
  );
  s = s.replace(/'''([^']+)'''/g, "<strong>$1</strong>");
  s = s.replace(/''([^']+)''/g, "<em>$1</em>");
  s = s.replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, "");
  s = s.replace(/<ref[^>]*\/>/gi, "");
  // Tidy debris left by removed templates: stray braces and the † coinage
  // marker, then trim the insides of parens/brackets and drop any left empty,
  // and collapse the doubled spaces these removals can leave behind.
  s = s.replace(/[{}]/g, "");
  s = s.replace(/†/g, "");
  // Unwrap raw inline HTML carried over from the Page: source (transliteration
  // spans, sup/sub, etc.), keeping any inner text. Our own <a>/<strong>/<em>
  // are untouched. Empty ones (e.g. a Greek span) collapse to nothing.
  s = s.replace(/<\/?(span|abbr|small|big|tt|sup|sub|bdi|bdo|u|s)\b[^>]*>/gi, "");
  s = s.replace(/\(\s+/g, "(").replace(/\s+\)/g, ")");
  s = s.replace(/\[\s+/g, "[").replace(/\s+\]/g, "]");
  s = s.replace(/\(\s*[,;]?\s*\)/g, "");
  s = s.replace(/\[\s*\]/g, "");
  s = s.replace(/[ \t]{2,}/g, " ");
  s = s.replace(/[ \t]+([,.;:)])/g, "$1");
  const paras = s
    .split(/\n{2,}/)
    .map(/** @param {string} p */ (p) => p.replace(/\n/g, " ").trim())
    .filter(Boolean);
  return paras.map((p) => `<p>${p}</p>`).join("\n");
}

/** @param {string} full */ function articleTitle(full) {
  return full.startsWith(PREFIX) ? full.slice(PREFIX.length) : full;
}
/** @param {string} t */
function isStructural(t) {
  return /^(Volume|Index|Classified|Preface|Initials|Contributors|Maps|Errata|List of|Notice)/i.test(
    t,
  );
}
/** @param {string} t */
function bucketOf(t) {
  const c = t.at(0)?.toLowerCase() ?? "_";
  if (c >= "a" && c <= "z") {
    const c2 = (t.at(1) ?? "").toLowerCase();
    return c2 >= "a" && c2 <= "z" ? c + c2 : c + "_";
  }
  return "_misc";
}
/** @param {string} t */ function slug(t) {
  return t
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

// ── ProofreadPage transclusion ───────────────────────────────────────
// EB1911 article pages (main namespace) are thin stubs: a {{EB1911}}
// header plus one or more <pages index="EB1911 - Volume N.djvu" .../>
// tags that transclude the proofread text from the Page: namespace. The
// real prose therefore lives in `Page:EB1911 - Volume N.djvu/<n>` pages,
// which share a physical page between adjacent articles — so we honor the
// <section> markers (onlysection / fromsection / tosection) that delimit
// each article within a page.

/** @param {string} s */ function unescapeXml(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

// The slice of a Page: text that actually gets transcluded (drop the
// noinclude header/footer; unwrap includeonly). Section markers are kept.
/** @param {string} pageText */ function transcludable(pageText) {
  return pageText
    .replace(/<noinclude>[\s\S]*?<\/noinclude>/gi, "")
    .replace(/<\/?includeonly>/gi, "");
}

/** @param {string} tag */ /** @param {string} tag @param {string} name */
function attr(tag, name) {
  // Values may be quoted with spaces (index="EB1911 - Volume 15.djvu") or a
  // bare token (include=879). Try the quoted form first.
  const m = tag.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|([^\\s/>]+))`, "i"));
  return m ? (m.at(1) ?? m.at(2)) : null;
}

// Expand an include="879,881-883" spec into [879,881,882,883].
/** @param {string} spec */
function parsePageList(spec) {
  const out = [];
  for (const part of spec.split(",")) {
    const m = part.trim().match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) {
      for (let n = +m[1]; n <= +m[2]; n++) out.push(n);
    } else if (/^\d+$/.test(part.trim())) {
      out.push(+part.trim());
    }
  }
  return out;
}

/** @param {string} text */ /** @param {string} text @param {string} label */
function sectionBody(text, label) {
  const m = text.match(
    new RegExp(
      `<section\\s+begin\\s*=\\s*"?${label}"?\\s*/>([\\s\\S]*?)<section\\s+end\\s*=\\s*"?${label}"?\\s*/>`,
      "i",
    ),
  );
  return m ? m[1] : null;
}
/** @param {string} text */ /** @param {string} text @param {string} label */
function fromSection(text, label) {
  const m = text.match(new RegExp(`<section\\s+begin\\s*=\\s*"?${label}"?\\s*/>([\\s\\S]*)$`, "i"));
  return m ? m[1] : text;
}
/** @param {string} text */ /** @param {string} text @param {string} label */
function toSection(text, label) {
  const m = text.match(new RegExp(`^([\\s\\S]*?)<section\\s+end\\s*=\\s*"?${label}"?\\s*/>`, "i"));
  return m ? m[1] : text;
}
/** @param {string} text */ function stripSectionTags(text) {
  return text.replace(/<section\s+(?:begin|end)\s*=\s*"?[^"/>]+"?\s*\/>/gi, "");
}

// Resolve one article stub's <pages> tags into concatenated wikitext.
/** @param {string} stub */ /** @param {string} stub @param {Map<string,string>} pageMap */
function resolveTransclusions(stub, pageMap) {
  const tags = stub.match(/<pages\b[^>]*>/gi);
  if (!tags) return null;
  let acc = "";
  for (const tag of tags) {
    const index = attr(tag, "index");
    if (!index) continue;
    const only = attr(tag, "onlysection");
    const fromSec = attr(tag, "fromsection");
    const toSec = attr(tag, "tosection");
    let nums;
    const include = attr(tag, "include");
    if (include) nums = parsePageList(include);
    else {
      const from = +(attr(tag, "from") || 0);
      const to = +(attr(tag, "to") || from);
      nums = [];
      for (let n = from; n <= to && n; n++) nums.push(n);
    }
    for (let i = 0; i < nums.length; i++) {
      const raw = pageMap.get(`${index}/${String(nums[i])}`);
      if (!raw) continue;
      let body = raw;
      if (only) {
        body = sectionBody(raw, only) ?? raw;
      } else {
        if (fromSec && i === 0) body = fromSection(body, fromSec);
        if (toSec && i === nums.length - 1) body = toSection(body, toSec);
      }
      acc += "\n" + stripSectionTags(body);
    }
  }
  return acc.trim() || null;
}

// ── stream-parse the dump: collect article stubs + Page: texts ───────
async function build() {
  if (!existsSync(DUMP)) {
    console.error(`no ${DUMP} — run the download first`);
    process.exit(1);
  }
  // Article stubs (main ns) keyed by display title; Page: texts keyed by
  // "EB1911 - Volume N.djvu/<n>". Both live in the same dump, so we gather
  // them in one streaming pass and resolve afterward.
  /** @type {{art:string,wt:string}[]} */
  const stubs = [];
  /** @type {Map<string,string>} */
  const pageMap = new Map();
  let scanned = 0;

  const bz = spawn("bzcat", [DUMP]);
  bz.on("error", (e) => {
    console.error("bzcat failed:", e);
    process.exit(1);
  });

  let buf = "";
  await new Promise((resolve, reject) => {
    bz.stdout.setEncoding("utf8");
    bz.stdout.on(
      "data",
      /** @param {string} chunk */ (chunk) => {
        buf += chunk;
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
            process.stdout.write(
              `\rscanned ${String(scanned)} pages, stubs ${String(stubs.length)}, pages ${String(pageMap.size)}…`,
            );

          const tm = block.match(/<title>([^<]*)<\/title>/);
          if (!tm) continue;
          const title = unescapeXml(tm[1]);

          const isArticle = title.startsWith(PREFIX);
          const isPage = title.startsWith("Page:EB1911 - Volume");
          if (!isArticle && !isPage) continue;

          const txtm = block.match(/<text[^>]*>([\s\S]*?)<\/text>/);
          if (!txtm) continue;
          const wt = unescapeXml(txtm[1]);

          if (isArticle) {
            const art = articleTitle(title);
            if (isStructural(art) || art.includes("/")) continue;
            stubs.push({ art, wt });
          } else {
            // "Page:EB1911 - Volume 15.djvu/879" → "EB1911 - Volume 15.djvu/879"
            pageMap.set(title.slice("Page:".length), transcludable(wt));
          }
        }
        if (buf.length > 50_000_000) buf = buf.slice(-1_000_000);
      },
    );
    bz.stdout.on("end", resolve);
    bz.stdout.on("error", reject);
  });

  // ── resolve stubs → articles, shard, index ──
  /** @type {Map<string,{id:string,title:string,html:string}[]>} */
  const buckets = new Map();
  const index = [];
  const seenIds = new Set();
  /** @type {Map<string,string>} */
  const images = new Map(); // on-disc name → canonical Commons file
  let kept = 0;
  for (const { art, wt } of stubs) {
    const resolved = resolveTransclusions(wt, pageMap) ?? wt; // fall back to inline
    const html = wikiToHtml(resolved, (ref) => images.set(ref.name, ref.file));
    if (!html) continue;
    let id = slug(art);
    if (!id) continue;
    if (seenIds.has(id)) id = `${id}-${String(kept)}`;
    seenIds.add(id);
    const bucket = bucketOf(art);
    const articles = buckets.get(bucket) ?? [];
    articles.push({ id, title: art, html });
    buckets.set(bucket, articles);
    index.push({ id, title: art, bucket });
    kept++;
  }

  for (const [bucket, arr] of buckets) {
    arr.sort((a, b) => a.title.localeCompare(b.title));
    writeFileSync(`${OUT_DIR}/${bucket}.json`, JSON.stringify(arr));
  }
  index.sort((a, b) => a.title.localeCompare(b.title));
  writeFileSync(`${OUT_DIR}/index.json`, JSON.stringify(index));

  // Manifest of every referenced plate, for the Commons fetcher + the optional
  // "Omnia Images" disc (#291). Sorted by on-disc name for determinism.
  const imageList = [...images.entries()]
    .map(([name, file]) => ({ name, file }))
    .sort((a, b) => a.name.localeCompare(b.name));
  writeFileSync(`${OUT_DIR}/_images.json`, JSON.stringify(imageList));

  console.log(
    `\nbuilt ${String(kept)} articles across ${String(buckets.size)} buckets ` +
      `(scanned ${String(scanned)} pages, ${String(pageMap.size)} Page: texts, ` +
      `${String(imageList.length)} plate refs) → ${OUT_DIR}`,
  );
}

const mode = process.argv[2] ?? "all";
if (mode === "download" || mode === "all") await download();
if (mode === "build" || mode === "all") await build();
