/**
 * Adds the world census's hand-download items to the Atlas manual-downloads
 * manifest (docs/superpowers/specs/atlas-manual-downloads.json):
 *
 * - every source whose availability is `manual` or `account`, and every
 *   `manual` item, de-duplicated across entities (one entry per URL);
 * - the `problems` a person can resolve in a browser (robots-forbidden or
 *   challenged catalogue searches, 403s, logins), one entry per host.
 *
 * Entries already in the manifest (matched by page or file URL) are kept as
 * they are. Entries this script made before are replaced, so it can be re-run.
 *
 *   bun research/world-census/build-manual-entries.ts
 *   bun scripts/atlas/manual-downloads-check.ts --write-md
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DirectorySource, Findings, Source } from "./types.ts";

const HERE = dirname(new URL(import.meta.url).pathname);
const MANIFEST = join(HERE, "../../docs/superpowers/specs/atlas-manual-downloads.json");
const MARK = "World census"; // every generated entry's `adds` starts with this

interface File_ {
  name: string;
  url?: string;
  size?: number;
  sizeKind?: "exact" | "approx" | "unknown";
}
interface Entry {
  section: string;
  source: string;
  edition: string;
  title: string;
  adds: string;
  page: string;
  steps: string;
  signup?: string;
  gotchas?: string;
  licence: string;
  obtained?: string;
  files: File_[];
  tree?: { pattern: string; count?: number };
}
interface Manifest {
  root: string;
  checked: string;
  sections: { id: string; title: string; intro: string }[];
  entries: Entry[];
}

const manifest = JSON.parse(readFileSync(MANIFEST, "utf8")) as Manifest;
const findings: Findings[] = readdirSync(join(HERE, "findings"))
  .filter((f) => f.endsWith(".json"))
  .map((f) => JSON.parse(readFileSync(join(HERE, "findings", f), "utf8")) as Findings);
const names = new Map(
  (
    JSON.parse(readFileSync(join(HERE, "entities.json"), "utf8")) as {
      entities: { id: string; name: string }[];
    }
  ).entities.map((e) => [e.id, e.name]),
);

// ------------------------------------------------------------------ sections

const SECTIONS = [
  manifest.sections.find((s) => s.id === "blocked")!,
  {
    id: "searches",
    title: "Catalogue searches to run in a browser (robots-forbidden or challenged)",
    intro:
      "The world census could not run these searches: the host's robots.txt forbids automated clients, or it answers them with a bot challenge, a 403 or a login. A person can run them in a browser. Save anything worth keeping (a record page, a downloaded file) in the folder; the census report's Problems section has every query with its entity.",
  },
  manifest.sections.find((s) => s.id === "account")!,
  manifest.sections.find((s) => s.id === "institution")!,
  {
    id: "purchase",
    title: "Purchase or request only (East View etc.)",
    intro:
      "Sold, or released only on written request, by a vendor or a national agency. Listed so the gap is on record; buy or request one only if it is worth it.",
  },
];
manifest.sections = SECTIONS;

// ------------------------------------------------------------------ helpers

const slug = (s: string): string =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s.-]/g, "")
    .replace(/[_\s]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 48)
    .replace(/-$/, "") || "item";
const FILE_RE =
  /\.(zip|7z|rar|tar|gz|tgz|iso|bin|gpkg|shp|csv|xml|json|pdf)(\?|$)|\/downloads\/|\/file\//i;
const isFile = (u: string): boolean => FILE_RE.test(u);
const fileName = (u: string): string => {
  const last = decodeURIComponent(
    new URL(u).pathname.split("/").filter(Boolean).pop() ?? "download",
  );
  return last.length > 3 ? last : "download";
};
function sizeOf(text: string): { size: number; sizeKind: "exact" | "approx" } | null {
  const b = /(\d{1,3}(?:,\d{3})+|\d{4,})\s*B\b/.exec(text);
  if (b) return { size: Number(b[1]!.replace(/,/g, "")), sizeKind: "exact" };
  const m = /(\d+(?:\.\d+)?)\s*(GB|MB|kB)\b/.exec(text);
  if (m) {
    const mult = m[2] === "GB" ? 1e9 : m[2] === "MB" ? 1e6 : 1e3;
    return { size: Math.round(Number(m[1]) * mult), sizeKind: "approx" };
  }
  return null;
}
const ents = (ids: string[]): string => {
  const n = [...new Set(ids)].map((id) => names.get(id) ?? id).sort();
  return n.length > 8 ? `${n.slice(0, 8).join(", ")} and ${n.length - 8} more` : n.join(", ");
};

/** Which section a source goes in. */
function sectionOf(s: Source, reasons: string[], text: string): string | null {
  const t = text.toLowerCase();
  if (s.availability.state === "lost") return null;
  if (
    /geospatial\.com|eastview\.com|landinfo\.com|tracks4africa|for sale|sold as|purchase|price|paid cd|on request|written request|request form|solicitud/.test(
      t,
    )
  )
    return "purchase";
  if (
    /princeton|university of toronto|utoronto|mcmaster|institution|subscrib|member(s)? of|campus|ukdataservice|ukborders|digimap/.test(
      t,
    ) &&
    s.availability.state === "account"
  )
    return "institution";
  if (/library copy|on-site|on site/.test(t)) return "institution";
  if (s.availability.state === "account" || reasons.includes("account")) return "account";
  return "blocked";
}

// ------------------------------------------------------------------ sources

interface Cand {
  key: string;
  src: Source;
  entities: string[];
  notes: string[];
  reasons: string[];
  url: string;
  directory: boolean;
}
/**
 * A phone-directory product read as a source, so it goes through the same
 * dedupe and sectioning. Its "detail" is the words the entry's `adds` uses.
 */
function directoryAsSource(p: DirectorySource): Source {
  return {
    id: p.id,
    name: p.name,
    publisher: p.publisher,
    type: "commercial",
    category: "commercial",
    ...(p.globalId ? { globalId: p.globalId } : {}),
    years: p.years,
    detail: "none",
    extent: p.extent,
    routing: "no",
    names: "no",
    addressRanges: "no",
    format: p.format,
    datum: null,
    availability: p.availability,
    licence: p.licence,
    evidence: p.evidence,
    languages: p.languages,
    verified: p.verified,
    caveats:
      `Phone directory (${p.listings} listings${p.listings === "business" ? "" : "; residential records are never fetched or stored"}). ${p.caveats ?? ""}`.trim(),
    origin: p.origin,
  };
}
const DETAIL_WORDS = (s: Source, directory: boolean): string =>
  directory ? "phone-directory" : s.detail;
const isDirectory = new Set<string>();

const cands = new Map<string, Cand>();
for (const f of findings) {
  const pick = new Map<string, { url: string; notes: string[]; reasons: string[] }>();
  const dirs = (f.directories?.products ?? []).map(directoryAsSource);
  for (const d of dirs) isDirectory.add(`${f.entity}|${d.id}`);
  const all = [...f.sources, ...dirs];
  const manual = [...f.manual, ...(f.directories?.manual ?? [])];
  for (const s of all) {
    if (s.availability.state === "manual" || s.availability.state === "account") {
      const url = s.availability.url ?? s.evidence[0]?.url;
      if (url) pick.set(s.id, { url, notes: [], reasons: [] });
    }
  }
  for (const m of manual) {
    const s = all.find((x) => x.id === m.source);
    if (!s || s.availability.state === "lost" || s.availability.state === "local") continue;
    const p = pick.get(m.source) ?? { url: m.url, notes: [], reasons: [] };
    p.notes.push(m.note);
    p.reasons.push(m.reason);
    if (isFile(m.url)) p.url = m.url;
    pick.set(m.source, p);
  }
  for (const [id, p] of pick) {
    const s = all.find((x) => x.id === id)!;
    const key = `${p.url}|${s.name.toLowerCase()}`;
    const c: Cand = cands.get(key) ?? {
      key,
      src: s,
      entities: [],
      notes: [],
      reasons: [],
      url: p.url,
      directory: isDirectory.has(`${f.entity}|${id}`),
    };
    c.entities.push(f.entity);
    for (const n of p.notes) if (!c.notes.includes(n)) c.notes.push(n);
    for (const r of p.reasons) if (!c.reasons.includes(r)) c.reasons.push(r);
    cands.set(key, c);
  }
}

// Kept entries: hand-written ones (not ours) win over a generated duplicate.
// An obtained entry is the owner's record that the file is in hand: kept even once its source is `local`.
const handWritten = manifest.entries.filter((e) => !e.adds.startsWith(MARK) || e.obtained);
const known = new Set(
  handWritten.flatMap((e) => [e.page, ...e.files.map((x) => x.url ?? "")]).filter(Boolean),
);
const knownHost = (u: string): boolean =>
  [...known].some((k) => {
    try {
      return new URL(k).pathname.length > 1 && (u.startsWith(k) || k.startsWith(u));
    } catch {
      return false;
    }
  });

/**
 * Classification read from each item's own notes (2026-11-25): agency sales or
 * written requests, institution-licensed data, and items another entry already covers.
 */
const OVERRIDE: Record<string, string> = {
  "kca-kcid": "purchase",
  "sla-street-directory-digital": "purchase",
  "ine-chile-cartografia": "purchase",
  "gku-archive": "purchase",
  "gsi-dm25k-image": "purchase",
  "gsi-dm2500": "purchase",
  "ncc-digital-25k": "purchase",
  "ngcc-1m-1994": "purchase",
  "soi-open-series-digital": "purchase",
  "cdngi-1-50k": "purchase",
  "bdtopo-nc-1992": "purchase",
  "dittt-nc-bd": "purchase",
  "dmti-canmap": "institution",
  "hist-can-rail": "skip", // borealis-historical-canadian-railroads
  "statcan-snf-1996": "skip", // statcan-street-files-1991-1996
};

const generated: Entry[] = [];
const eastView: Cand[] = [];
let skippedKnown = 0;
for (const c of cands.values()) {
  if (known.has(c.url) || knownHost(c.url)) {
    skippedKnown++;
    continue;
  }
  const s = c.src;
  const text = [
    s.name,
    s.publisher,
    s.availability.method,
    s.caveats ?? "",
    s.licence ?? "",
    c.url,
    ...c.notes,
  ].join(" ");
  const override = OVERRIDE[slug(s.globalId ?? s.id)];
  if (override === "skip") {
    skippedKnown++;
    continue;
  }
  const section = override ?? sectionOf(s, c.reasons, text);
  if (!section) continue;
  if (section === "purchase" && /geospatial\.com|eastview\.com/.test(c.url)) {
    eastView.push(c);
    continue;
  }
  const years = s.years.map((y) => (y.from === y.to ? `${y.from}` : `${y.from}-${y.to}`)).join(",");
  const size = sizeOf(`${s.availability.method} ${c.notes.join(" ")}`);
  const files: File_[] = isFile(c.url)
    ? [{ name: fileName(c.url), url: c.url, ...(size ?? { sizeKind: "unknown" as const }) }]
    : [];
  const reason = c.reasons.length ? c.reasons.join(", ") : s.availability.state;
  const onSite = /library copy|on-site|on site/i.test(text);
  generated.push({
    section,
    source: slug(s.globalId ?? s.id),
    edition: slug(years || "all"),
    title: `${s.name} (${ents(c.entities)})`,
    adds: `${MARK}: ${DETAIL_WORDS(s, !!c.directory)} data, ${years || "years not stated"}, for ${ents(c.entities)}. ${s.caveats ?? ""}`.trim(),
    page: s.evidence[0]?.url && !isFile(s.evidence[0].url) ? s.evidence[0].url : c.url,
    steps:
      section === "blocked"
        ? `Open ${c.url} in a browser${c.reasons.includes("bot-challenge") ? " and let the bot check pass" : ""}, then save ${files.length ? "the file" : "the downloads"} here.`
        : section === "purchase"
          ? `Order or request it from ${s.publisher} (${c.url}).`
          : onSite
            ? `A library holds the disc for consultation on site (${c.url}). Ask the library, or a colleague who can visit, whether a copy or an extract can be made.`
            : `Sign in at ${new URL(c.url).origin}, then download from ${c.url}.`,
    ...(section !== "blocked"
      ? {
          signup:
            section === "account"
              ? `Free account at ${new URL(c.url).origin} (self sign-up; the census did not register).`
              : section === "institution" && onSite
                ? `On-site consultation at ${new URL(c.url).hostname}; no download.`
                : section === "institution"
                  ? `Only members of a subscribing institution (${new URL(c.url).hostname}); no self sign-up.`
                  : `Purchase or written request to ${s.publisher}.`,
        }
      : {}),
    gotchas: [`Why manual: ${reason}.`, s.availability.method, ...c.notes]
      .filter(Boolean)
      .join(" "),
    licence: s.licence ?? "not recorded",
    files,
    ...(files.length ? {} : { tree: { pattern: "*" } }),
  });
}

// East View / geospatial.com: one entry, the countries listed.
if (eastView.length) {
  const rows = eastView.map((c) => `${ents(c.entities)}: ${c.src.name} (${c.url})`).sort();
  generated.push({
    section: "purchase",
    source: "eastview-geospatial",
    edition: "topographic-series",
    title: `East View Geospatial: national topographic and city-plan series (${eastView.length} listings)`,
    adds: `${MARK}: East View sells print, raster and vector editions of national topographic series (many 1980s–2000s, some from Soviet military mapping). The only source found for several countries' pre-2007 1:50,000 vector data. Listings: ${rows.join("; ")}.`,
    page: "https://geospatial.com/",
    steps:
      "Request a quote from East View for the country and series wanted; ask for vector (not scanned) editions and their survey dates.",
    signup: "Purchase from East View Geospatial (commercial; quote on request).",
    gotchas:
      "Prices and formats are per quote; the vector editions are often recent re-digitisations of older sheets, so check each sheet's survey date.",
    licence: "commercial",
    files: [],
    tree: { pattern: "*" },
  });
}

// ------------------------------------------------------------------ problems → searches

const BROWSER =
  /challenge|anubis|cloudflare|waf|interstitial|incapsula|captcha|bot-check|pardon our|attention required|robots|403|forbidden|log ?in|logged|account/i;
const NOT_BROWSER =
  /does not resolve|dns|refuses connections|certificate|timed? ?out|curl 28|no connection/i;
const hostOf = (h: string): string =>
  h
    .split(/[\s;(]/)[0]!
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "") || h;
const byHost = new Map<string, { entity: string; query: string; error: string; lang?: string }[]>();
for (const f of findings) {
  for (const p of f.problems ?? []) {
    if (!BROWSER.test(p.error) || NOT_BROWSER.test(p.error)) continue;
    const h = hostOf(p.host);
    if (!/\./.test(h)) continue;
    byHost.set(h, [
      ...(byHost.get(h) ?? []),
      { entity: f.entity, query: p.query, error: p.error, lang: p.language },
    ]);
  }
}
for (const [host, rows] of [...byHost].sort((a, b) => b[1].length - a[1].length)) {
  const qs = [...new Set(rows.map((r) => `${r.query}${r.lang ? ` [${r.lang}]` : ""}`))];
  const shown = qs.slice(0, 12);
  const errors = [...new Set(rows.map((r) => r.error))].slice(0, 2).join(" / ");
  generated.push({
    section: "searches",
    source: slug(host),
    edition: "searches",
    title: `${host}: ${rows.length} search${rows.length === 1 ? "" : "es"} for ${ents(rows.map((r) => r.entity))}`,
    adds: `${MARK}: catalogue searches the census could not run (${new Set(rows.map((r) => r.entity)).size} entities). A hit may add a source the census missed.`,
    page: `https://${host}/`,
    steps: `In a browser, open https://${host}/ and run: ${shown.join("; ")}${qs.length > shown.length ? `; and ${qs.length - shown.length} more (report.html, Problems, ${host})` : ""}. Save useful record pages or files here.`,
    gotchas: `Automated access failed: ${errors}`,
    licence: "per record",
    files: [],
    tree: { pattern: "*" },
  });
}

// ------------------------------------------------------------------ write

// Keep places unique: source/edition pairs collide when two items share a slug.
const seen = new Set(handWritten.map((e) => `${e.source}/${e.edition}`));
for (const e of generated) {
  let ed = e.edition;
  for (let n = 2; seen.has(`${e.source}/${ed}`); n++) ed = `${e.edition}-${n}`;
  e.edition = ed;
  seen.add(`${e.source}/${ed}`);
}
const order = new Map(SECTIONS.map((s, i) => [s.id, i]));
manifest.entries = [...handWritten, ...generated].sort(
  (a, b) => order.get(a.section)! - order.get(b.section)!,
);
manifest.checked = "2026-11-25";
writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
const count = new Map<string, number>();
for (const e of manifest.entries) count.set(e.section, (count.get(e.section) ?? 0) + 1);
console.log(
  `candidates ${cands.size}, already listed ${skippedKnown}, generated ${generated.length}; by section: ${[...count].map(([k, n]) => `${k} ${n}`).join(", ")}`,
);
