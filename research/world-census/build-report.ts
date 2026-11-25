/**
 * Builds report.html: one self-contained static page (inline CSS and JS, no
 * external requests) from entities.json, years.json and findings/*.json.
 *
 *   bun research/world-census/build-report.ts
 *
 * Phase 3 runs this; regional agents never rebuild or commit report.html.
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AtlasRecord, AtlasStatusFile, FeatureKey } from "./atlas-status.ts";
import {
  CHECKLIST,
  CHECKLIST_LABEL,
  RANGE,
  type DirectorySource,
  type Entity,
  type Findings,
  type Source,
  type Year,
} from "./types.ts";

const HERE = dirname(new URL(import.meta.url).pathname);
const { entities, meta } = JSON.parse(readFileSync(join(HERE, "entities.json"), "utf8")) as {
  entities: Entity[];
  meta: { excluded: { name: string; reason: string }[] };
};
const { years } = JSON.parse(readFileSync(join(HERE, "years.json"), "utf8")) as { years: Year[] };
const findings = new Map<string, Findings>();
for (const f of readdirSync(join(HERE, "findings")).filter((n) => n.endsWith(".json"))) {
  const json = JSON.parse(readFileSync(join(HERE, "findings", f), "utf8")) as Findings;
  findings.set(json.entity, json);
}
const byId = new Map(entities.map((e) => [e.id, e]));
const atlas = JSON.parse(readFileSync(join(HERE, "atlas-status.json"), "utf8")) as AtlasStatusFile;

const REGIONS: Record<string, string> = {
  "nam-car": "North America & Caribbean",
  latam: "Latin America",
  "w-europe": "Western Europe",
  "nc-europe": "Northern & Central Europe",
  "e-europe": "Balkans & former USSR",
  mena: "Middle East & North Africa",
  "africa-wc": "West & Central Africa",
  "africa-es": "East & Southern Africa",
  asia: "Asia",
  oceania: "Oceania",
};

// ------------------------------------------------------------------ helpers

const esc = (v: unknown): string =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
const safeUrl = (u: string | null): string | null => (u && /^https?:\/\//.test(u) ? u : null);
const link = (u: string | null, text?: string): string => {
  const s = safeUrl(u);
  return s ? `<a href="${esc(s)}" rel="noreferrer">${esc(text ?? s)}</a>` : esc(text ?? "");
};
const anchor = (id: string): string => `e-${id.replace(/[^A-Za-z0-9-]/g, "_")}`;
const entityLink = (id: string): string =>
  `<a href="#${anchor(id)}">${esc(byId.get(id)?.name ?? id)}</a>`;

const DETAIL_RANK: Record<string, number> = {
  street: 4,
  roads: 3,
  boundaries: 2,
  none: 1,
  unknown: 0,
};
const AVAIL_RANK: Record<string, number> = {
  local: 5,
  downloadable: 4,
  manual: 3,
  account: 2,
  unknown: 1,
  lost: 0,
};

/** A source colours the matrix only when its years are dated (basis known) or it was verified. */
const counts = (s: Source): boolean => s.verified || s.years.every((y) => y.basis !== "unknown");
const covers = (s: Source, y: number): boolean => s.years.some((r) => r.from <= y && y <= r.to);
const rank = (s: Source): number =>
  DETAIL_RANK[s.detail]! * 100 +
  (s.extent === "national" ? 10 : 0) +
  AVAIL_RANK[s.availability.state]!;

function existsIn(e: Entity, y: number): boolean {
  const yr = years.find((x) => x.year === y);
  return !!yr && yr.any.includes(e.id);
}

type Cell =
  | { kind: "absent" }
  | { kind: "unresearched" }
  | { kind: "nothing" }
  | { kind: "source"; source: Source };

function cell(e: Entity, y: number): Cell {
  if (!existsIn(e, y)) return { kind: "absent" };
  const f = findings.get(e.id);
  const best = (f?.sources ?? [])
    .filter((s) => counts(s) && covers(s, y) && s.detail !== "unknown")
    .sort((a, b) => rank(b) - rank(a))[0];
  if (best && best.detail !== "none") return { kind: "source", source: best };
  return f?.status === "complete" ? { kind: "nothing" } : { kind: "unresearched" };
}

const AV_LETTER: Record<string, string> = {
  local: "H",
  downloadable: "D",
  manual: "M",
  account: "A",
  unknown: "?",
  lost: "L",
};
function plainCell(e: Entity, y: number): string {
  const c = cell(e, y);
  if (c.kind === "absent") return `<td class="c-absent" title="did not exist"></td>`;
  if (c.kind === "unresearched")
    return `<td class="c-unres" title="${y}: not yet researched"></td>`;
  if (c.kind === "nothing")
    return `<td class="c-nothing" title="${y}: searched, nothing found">·</td>`;
  const s = c.source;
  const title = `${y}: ${s.name} — ${s.detail}${s.extent === "partial" ? " (partial)" : ""}, ${s.availability.state}`;
  const retro = s.years.some((r) => r.from <= y && y <= r.to && r.basis === "retro-filter");
  return `<td class="c-${s.detail} a-${s.availability.state}${s.extent === "partial" ? " partial" : ""}${s.verified ? "" : " unver"}" title="${esc(title)}${retro ? " (retro-filtered)" : ""}${s.verified ? "" : " (NOT VERIFIED)"}">${AV_LETTER[s.availability.state]}${s.extent === "partial" ? "½" : ""}${retro ? "r" : ""}${s.verified ? "" : "*"}</td>`;
}

function cellHtml(e: Entity, y: number): string {
  const dirs = existsIn(e, y) ? dirCover(e, y) : [];
  const td0 = plainCell(e, y);
  const td = dirs.length
    ? td0
        .replace(/^<td class="/, '<td class="has-dir ')
        .replace(/title="/, `title="☎ ${esc(dirs.map((p) => p.name).join("; "))}. `)
    : td0;
  const m = atlasMarks.get(`${e.id}|${y}`);
  if (!m) return td;
  const tip = `In Atlas (${m.mark}): ${m.titles.join(", ")}`;
  return td
    .replace(/^<td class="/, `<td class="in-atlas ia-${m.mark} `)
    .replace(/title="/, `title="${esc(tip)}. `)
    .replace(/<\/td>$/, `<b class="star">${MARK_GLYPH[m.mark]}</b></td>`);
}

function bestOverall(e: Entity): Source | undefined {
  const f = findings.get(e.id);
  return (f?.sources ?? [])
    .filter(
      (s) =>
        counts(s) &&
        s.detail !== "unknown" &&
        s.years.some((r) => r.to >= RANGE.from && r.from <= RANGE.to),
    )
    .sort((a, b) => rank(b) - rank(a) || b.years.length - a.years.length)[0];
}

const yearsText = (s: Source): string =>
  s.years.map((r) => `${r.from === r.to ? r.from : `${r.from}–${r.to}`} (${r.basis})`).join(", ");
const statusOf = (e: Entity, date: string): string =>
  e.periods.find((p) => p.from <= date && (p.to === null || p.to >= date))?.status ?? "—";

// ------------------------------------------------------------------ In Atlas

type Mark = "published" | "staged" | "decoded";
const MARK_GLYPH: Record<Mark, string> = { published: "★", staged: "☆", decoded: "◇" };
const MARK_RANK: Record<Mark, number> = { published: 3, staged: 2, decoded: 1 };

/** The strongest Atlas mark an entity-year carries: a map edition of that year (or a decode of it). */
const atlasMarks = new Map<string, { mark: Mark; titles: string[] }>();
for (const r of atlas.records) {
  if (r.kind === "overlay" || !r.years) continue;
  const mark: Mark =
    r.status === "published" ? "published" : r.status === "staged" ? "staged" : "decoded";
  for (const id of r.entities)
    for (let y = r.years.from; y <= r.years.to; y++) {
      const k = `${id}|${y}`;
      const cur = atlasMarks.get(k);
      if (!cur) atlasMarks.set(k, { mark, titles: [r.title] });
      else {
        cur.titles.push(r.title);
        if (MARK_RANK[mark] > MARK_RANK[cur.mark]) cur.mark = mark;
      }
    }
}

/** A census source's badge: shipped (a published Atlas disc is built from it), staged, decoded, else researched. */
type Badge = "shipped" | "staged" | "decoded" | "researched";
const BADGE_RANK: Record<Badge, number> = { shipped: 3, staged: 2, decoded: 1, researched: 0 };
const sourceBadges = new Map<string, { badge: Badge; discs: string[] }>();
for (const r of atlas.records) {
  if (!r.censusSource) continue;
  const badge: Badge =
    r.status === "published" ? "shipped" : r.status === "staged" ? "staged" : "decoded";
  const cur = sourceBadges.get(r.censusSource.id) ?? { badge: "researched" as Badge, discs: [] };
  cur.discs.push(r.id);
  if (BADGE_RANK[badge] > BADGE_RANK[cur.badge]) cur.badge = badge;
  sourceBadges.set(r.censusSource.id, cur);
}
const badgeOf = (sourceId: string): string => {
  const b = sourceBadges.get(sourceId);
  const kind: Badge = b?.badge ?? "researched";
  const title = b
    ? `In Atlas: ${b.discs.join(", ")}`
    : "researched; nothing built from it in Atlas";
  return `<span class="atlas-badge ab-${kind}" title="${esc(title)}">${kind}</span>`;
};

const FEATURE_LABEL: Record<FeatureKey, string> = {
  draw: "Draw",
  names: "Names",
  addresses: "Addresses",
  routing: "Routing",
  pois: "POIs",
};
const TICK = { yes: "✓", partial: "◐", no: "✗", na: "–" } as const;
const TICK_RANK = { yes: 3, partial: 2, no: 1, na: 0 } as const;
const STATUS_RANK: Record<string, number> = {
  published: 4,
  staged: 3,
  "built-not-published": 2,
  "decoded-not-built": 1,
  "researched-only": 0,
};

const featCell = (r: AtlasRecord, k: FeatureKey): string => {
  const f = r.features[k];
  return `<td class="ft ft-${f.state}" data-sort="${TICK_RANK[f.state]}" title="${esc(f.why ?? (f.state === "yes" ? "yes" : ""))}">${TICK[f.state]}</td>`;
};
const yearsOf = (r: AtlasRecord): string =>
  r.years
    ? r.years.from === r.years.to
      ? String(r.years.from)
      : `${r.years.from}–${r.years.to}`
    : "—";
const versionOf = (r: AtlasRecord): string =>
  r.published
    ? `v${r.published.version} · ${(r.published.bytes / 1e6).toFixed(r.published.bytes < 1e8 ? 1 : 0)} MB`
    : r.staged
      ? `staged${r.staged.version ? ` v${r.staged.version}` : ""} · ${(r.staged.bytes / 1e6).toFixed(0)} MB`
      : "—";
const sourceCell = (r: AtlasRecord): string => {
  const cs = r.censusSource;
  const link =
    cs && byId.has(cs.entity) ? ` <a href="#${anchor(cs.entity)}">[census: ${esc(cs.id)}]</a>` : "";
  return `${esc(r.source)}${link}`;
};

function atlasRow(r: AtlasRecord): string {
  return `<tr><td data-sort="${esc(r.id)}"><b>${esc(r.title)}</b><br><small>${esc(r.id)}</small></td><td>${esc(r.kind)}</td><td>${esc(r.country)}</td><td data-sort="${r.years?.from ?? 0}">${yearsOf(r)}</td><td>${sourceCell(r)}</td><td data-sort="${STATUS_RANK[r.status]}"><span class="atlas-badge as-${r.status}">${esc(r.status)}</span></td><td>${esc(versionOf(r))}</td>${(["draw", "names", "addresses", "routing", "pois"] as const).map((k) => featCell(r, k)).join("")}<td><small>${esc(r.notes.join(" "))}</small></td></tr>`;
}

function atlasSection(): string {
  const counts = new Map<string, number>();
  for (const r of atlas.records) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
  const summary = [...counts].map(([k, n]) => `${esc(k)} ${n}`).join(", ");
  const head = `<tr><th>Package</th><th>Kind</th><th>Country</th><th>Years</th><th>Source</th><th>Status</th><th>Version · size</th>${(Object.keys(FEATURE_LABEL) as FeatureKey[]).map((k) => `<th>${FEATURE_LABEL[k]}</th>`).join("")}<th>Notes</th></tr>`;
  return `<p>${atlas.records.length} packages and decodes (${summary}), generated ${esc(atlas.generated)} by <code>atlas-status.ts</code> from the edition catalogue, the live channel pointers, the staged <code>disc-*</code> prereleases and the decode spec. Features: ✓ yes · ◐ partial · ✗ no · – not applicable (hover a cell for the reason). Publication dates are not shown: the channel pointer carries none.</p>
<div>${textFilterBar}<table class="sortable filterable atlas-table"><thead>${head}</thead><tbody>${atlas.records.map(atlasRow).join("")}</tbody></table></div>`;
}

function atlasGaps(): string {
  const rows: string[] = [];
  for (const r of atlas.records)
    for (const k of Object.keys(FEATURE_LABEL) as FeatureKey[]) {
      const f = r.features[k];
      if (f.state === "yes" || f.state === "na") continue;
      rows.push(
        `<tr><td data-sort="${esc(r.id)}">${esc(r.title)}</td><td data-sort="${r.years?.from ?? 0}">${yearsOf(r)}</td><td>${esc(r.status)}</td><td>${FEATURE_LABEL[k]}</td><td class="ft ft-${f.state}">${TICK[f.state]} ${esc(f.state)}</td><td>${esc(f.why ?? "")}</td></tr>`,
      );
    }
  for (const m of atlas.missingYears)
    rows.push(
      `<tr><td data-sort="year-${m.year}"><i>no edition</i></td><td data-sort="${m.year}">${m.year}</td><td>missing</td><td>Whole year</td><td class="ft ft-no">✗ no</td><td>${esc(m.reason)}${m.census ? ` Best census source: ${esc(m.census)}.` : ""}</td></tr>`,
    );
  return `<p>Every Atlas edition or decode that lacks a feature (✗) or has it only in part (◐), and every year of 1980–2007 with no map at all. ${rows.length} rows.</p>
<div>${textFilterBar}<table class="sortable filterable"><thead><tr><th>Edition</th><th>Year</th><th>Status</th><th>Feature</th><th>State</th><th>Why</th></tr></thead><tbody>${rows.join("")}</tbody></table></div>`;
}

function atlasBox(e: Entity): string {
  const recs = atlas.records.filter((r) => r.entities.includes(e.id));
  if (recs.length === 0)
    return `<div class="atlas-box ab-none"><b>In Atlas:</b> nothing for ${esc(e.name)} yet (Atlas draws its built-in base map only).</div>`;
  const head = `<tr><th>Package</th><th>Years</th><th>Status</th>${(Object.keys(FEATURE_LABEL) as FeatureKey[]).map((k) => `<th>${FEATURE_LABEL[k]}</th>`).join("")}</tr>`;
  const rows = recs
    .map(
      (r) =>
        `<tr><td>${esc(r.title)}</td><td>${yearsOf(r)}</td><td><span class="atlas-badge as-${r.status}">${esc(r.status)}</span></td>${(["draw", "names", "addresses", "routing", "pois"] as const).map((k) => featCell(r, k)).join("")}</tr>`,
    )
    .join("");
  const missing =
    e.id === "2-USA"
      ? `<p><small>No map for: ${atlas.missingYears.map((m) => m.year).join(", ")} (see Gaps in Atlas).</small></p>`
      : "";
  return `<div class="atlas-box"><b>In Atlas:</b> ${recs.length} package${recs.length === 1 ? "" : "s"} <a href="#atlas">(all of Atlas)</a><table>${head}${rows}</table>${missing}</div>`;
}

// ------------------------------------------------------------------ directories

/** The published Businesses overlay, read from atlas-status.json (itself from the live channel pointer). */
const businessesDisc = atlas.records.find((r) => r.id === "atlas-businesses") ?? null;
interface DirRow {
  entity: Entity;
  p: DirectorySource;
}
const dirRows: DirRow[] = [];
for (const e of entities)
  for (const p of findings.get(e.id)?.directories?.products ?? []) dirRows.push({ entity: e, p });
const obtainable = (p: DirectorySource): boolean =>
  p.availability.state === "downloadable" || p.availability.state === "manual";
/** A product a person can only consult where a library holds it. */
const libraryOnly = (e: Entity, p: DirectorySource): boolean =>
  p.availability.state === "manual" &&
  (findings.get(e.id)?.directories?.manual ?? []).some(
    (m) => m.source === p.id && /library copy|on-site|on site/i.test(m.note),
  );
const listedYears = (p: DirectorySource): string =>
  p.years.map((r) => `${r.from === r.to ? r.from : `${r.from}–${r.to}`} (${r.basis})`).join(", ");
const coversDir = (p: DirectorySource, y: number): boolean =>
  p.listings !== "residential" &&
  (p.years.some((r) => r.from <= y && y <= r.to) || p.edition === y);
const num = (n: number | null): string => (n === null ? "?" : n.toLocaleString("en-US"));
const TRI_MARK = { yes: "✓", no: "✗", unknown: "?" } as const;

function inAtlasOf(p: DirectorySource): string {
  if (!p.atlasYears?.length || !businessesDisc) return "—";
  const pub = businessesDisc.published;
  const v = pub
    ? `atlas-businesses v${String(pub.version)} (published, sha256 ${pub.sha256.slice(0, 8)}…)`
    : `atlas-businesses (${businessesDisc.status})`;
  return `<span class="atlas-badge ${pub ? "ab-shipped" : "ab-staged"}">${esc(v)}</span><br><small>${esc(p.atlasYears.join(", "))}</small>`;
}

function recordsText(p: DirectorySource): string {
  const r = p.records;
  const parts = [`total ${num(r.total)}`, `business ${num(r.business)}`];
  if (p.listings !== "business") parts.push(`residential ${num(r.residential)}`);
  return `${esc(parts.join(" · "))}<br><small>${esc(r.basis)}${r.note ? `: ${esc(r.note)}` : ""}</small>`;
}
const fieldsText = (p: DirectorySource): string =>
  `class. ${TRI_MARK[p.fields.classification]} · geocodes ${TRI_MARK[p.fields.geocodes]} · fine postcode ${TRI_MARK[p.fields.finePostcode]} · house no. ${TRI_MARK[p.fields.houseNumbers]} · fax ${TRI_MARK[p.fields.fax]}${p.fields.classificationNote ? `<br><small>${esc(p.fields.classificationNote)}</small>` : ""}`;
function geocodingText(p: DirectorySource): string {
  if (!p.geocoding?.length) return "—";
  const pc = (n: number, d: number): string => `${((100 * n) / d).toFixed(1)}%`;
  return p.geocoding
    .map(
      (g) =>
        `${num(g.listings)}: address ${pc(g.interpolated, g.listings)} · street ${pc(g.street, g.listings)} · fine postcode ${pc(g.finePostcode, g.listings)} · postcode ${pc(g.postcode, g.listings)} · unplaced ${pc(g.unmatched, g.listings)}<br><small>${esc(g.scope)}</small>`,
    )
    .join("<br>");
}

function dirRowHtml(r: DirRow, withEntity: boolean): string {
  const p = r.p;
  return `<tr data-region="${esc(r.entity.region)}">${withEntity ? `<td>${entityLink(r.entity.id)}</td>` : ""}<td><b>${esc(p.name)}</b>${p.verified ? "" : ' <span class="badge unver-badge">not verified</span>'}<br><small>${esc(p.publisher)}</small></td><td>${esc(p.medium)}</td><td class="dl-${esc(p.listings)}">${esc(p.listings)}</td><td data-sort="${p.edition ?? 0}">${esc(p.edition ?? "?")}<br><small>${esc(listedYears(p))}${p.vintage ? `; ${esc(p.vintage)}` : ""}</small></td><td>${esc(p.extent)}${p.extentNote ? `<br><small>${esc(p.extentNote)}</small>` : ""}</td><td data-sort="${p.records.business ?? p.records.total ?? -1}">${recordsText(p)}</td><td>${fieldsText(p)}</td><td>${esc(p.format)}</td><td>${esc(p.decode)}${p.decodeNote ? `<br><small>${esc(p.decodeNote)}</small>` : ""}</td><td>${inAtlasOf(p)}</td><td>${geocodingText(p)}</td><td>${esc(p.availability.state)}<br>${link(p.availability.url, "link")}<br><small>${esc(p.availability.method)}</small></td><td>${esc(p.licence ?? "—")}</td><td>${p.evidence.map((x) => `${link(x.url, "evidence")}: ${esc(x.note)}`).join("<br>")}${p.caveats ? `<br><small>${esc(p.caveats)}</small>` : ""}</td></tr>`;
}
const DIR_HEAD = (withEntity: boolean): string =>
  `<tr>${withEntity ? "<th>Entity</th>" : ""}<th>Product</th><th>Medium</th><th>Listings</th><th>Edition · data</th><th>Extent</th><th>Records</th><th>Fields</th><th>Format</th><th>Decode</th><th>In Atlas</th><th>Geocoding precision</th><th>Availability</th><th>Licence</th><th>Evidence</th></tr>`;

function directoriesSection(): string {
  const byRegion = new Map<
    string,
    { found: number; none: number; unres: number; products: number; obtainable: number; business: number; download: number; library: number }
  >();
  for (const e of entities) {
    const d = findings.get(e.id)?.directories;
    const r = byRegion.get(e.region) ?? { found: 0, none: 0, unres: 0, products: 0, obtainable: 0, business: 0, download: 0, library: 0 };
    if (!d || d.state === "not-searched") r.unres++;
    else if (d.state === "found") r.found++;
    else r.none++;
    for (const p of d?.products ?? []) {
      r.products++;
      if (obtainable(p)) r.obtainable++;
      if (p.availability.state === "downloadable") r.download++;
      if (libraryOnly(e, p)) r.library++;
      if (p.listings !== "residential") r.business++;
    }
    byRegion.set(e.region, r);
  }
  const regionRows = Object.entries(REGIONS)
    .map(([k, name]) => {
      const r = byRegion.get(k) ?? { found: 0, none: 0, unres: 0, products: 0, obtainable: 0, business: 0, download: 0, library: 0 };
      return `<tr><td>${esc(name)}</td><td>${r.found}</td><td>${r.none}</td><td>${r.unres}</td><td>${r.products}</td><td>${r.business}</td><td>${r.download}</td><td>${r.library}</td><td>${r.obtainable - r.download - r.library}</td><td>${r.products - r.obtainable}</td></tr>`;
    })
    .join("");
  const us = dirRows.filter(
    (r) => r.entity.id === "2-USA" && (r.p.atlasYears?.length || r.p.decode !== "not-decoded"),
  );
  const disc = businessesDisc?.published
    ? `The published <code>atlas-businesses</code> disc is channel version ${esc(businessesDisc.published.version)} (${(businessesDisc.published.bytes / 1e6).toFixed(0)} MB, sha256 <code>${esc(businessesDisc.published.sha256.slice(0, 16))}…</code>). ${esc(businessesDisc.notes.join(" "))}`
    : "The atlas-businesses disc is not published.";
  return `<p>Phone and business directories, 1980–2007: CD-ROM phone books, online and videotex directories, business directories and government business registers with addresses. They are a dimension of their own: they never colour the map matrix (a <span class="has-dir-key">☎ underline</span> marks an entity-year that a business or mixed directory covers). <b>Residential listings are personal data:</b> a residential or mixed product is recorded (that it exists, its published counts), but its records are never fetched, printed or stored. "Downloadable" means a copy can be fetched today; "library copy only" means a library holds the disc for consultation on site; "other by hand" covers robots-blocked, challenged or purchasable copies.</p>
<table><thead><tr><th>Region</th><th>Entities with a product</th><th>Searched, none</th><th>Not searched</th><th>Products</th><th>Business or mixed</th><th>Downloadable</th><th>Library copy only (on site)</th><th>Other by hand</th><th>Not obtainable</th></tr></thead><tbody>${regionRows}</tbody></table>
<h3 id="directories-us">United States: the directories Atlas found, decoded or shipped</h3>
<p>${disc} Geocoding precision is the build's own count per listing year: placed at the address (interpolated on a street map, or the disc's own address point), at the street, by fine postcode (ZIP+4), at the postcode's centre, or unplaced.</p>
<div>${textFilterBar}<table class="sortable filterable dir-table"><thead>${DIR_HEAD(false)}</thead><tbody>${us.map((r) => dirRowHtml(r, false)).join("")}</tbody></table></div>
<h3 id="directories-all">Every directory product (${dirRows.length})</h3>
<div>${filterBar}<table class="sortable filterable dir-table"><thead>${DIR_HEAD(true)}</thead><tbody>${dirRows.map((r) => dirRowHtml(r, true)).join("")}</tbody></table></div>`;
}

function directoriesBox(e: Entity): string {
  const d = findings.get(e.id)?.directories;
  if (!d) return "<h3>Phone directories</h3><p>Not searched yet.</p>";
  const rows = d.products.map((p) => dirRowHtml({ entity: e, p }, false)).join("");
  const searches = d.searches
    .map(
      (q) =>
        `<tr class="r-${q.result}"><td>${esc(q.date)}</td><td>${esc(q.language)}</td><td>${esc(q.where)}</td><td>${esc(q.query)}</td><td>${esc(q.result)}</td><td>${esc(q.note ?? "")}</td></tr>`,
    )
    .join("");
  return `<h3>Phone directories: ${esc(d.state)} (${d.products.length} product${d.products.length === 1 ? "" : "s"})</h3>
${d.coveredBy?.length ? `<p>Covered by the directories of: ${d.coveredBy.map(entityLink).join(", ")}.</p>` : ""}${d.note ? `<p><small>${esc(d.note)}</small></p>` : ""}
${rows ? `<table class="dir-table"><thead>${DIR_HEAD(false)}</thead><tbody>${rows}</tbody></table>` : ""}
${searches ? `<details><summary>${d.searches.length} directory searches</summary><table><thead><tr><th>Date</th><th>Lang</th><th>Where</th><th>Query</th><th>Result</th><th>Note</th></tr></thead><tbody>${searches}</tbody></table></details>` : ""}
${d.manual.length ? `<p>Manual: ${d.manual.map((m) => `${esc(m.source)} (${esc(m.reason)}) ${link(m.url)}`).join("; ")}</p>` : ""}`;
}

/** The directory products of an entity that cover a year (business or mixed). */
const dirCover = (e: Entity, y: number): DirectorySource[] =>
  (findings.get(e.id)?.directories?.products ?? []).filter((p) => coversDir(p, y));

// ------------------------------------------------------------------ sections

function yearSection(y: Year): string {
  const changes = y.changes.filter((c) => c.kind !== "border");
  const borders = y.changes.filter((c) => c.kind === "border");
  const rows = y.any
    .map((id) => byId.get(id)!)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => {
      const c = cell(e, y.year);
      const best =
        c.kind === "source"
          ? `<span class="badge c-${c.source.detail}">${esc(c.source.detail)}</span> ${esc(c.source.name)} ${badgeOf(c.source.id)}`
          : c.kind === "nothing"
            ? "nothing found"
            : "not yet researched";
      return `<tr data-region="${esc(e.region)}"><td>${entityLink(e.id)}</td><td>${esc(REGIONS[e.region])}</td><td>${esc(statusOf(e, `${y.year}-01-01`))}</td><td>${esc(statusOf(e, `${y.year}-12-31`))}</td><td>${best}</td></tr>`;
    })
    .join("");
  const ct = (k: "jan1" | "dec31" | "any"): string => {
    const c = y.counts[k];
    return `${c.total} (${c.sovereign} sovereign, ${c.dependency} dependencies, ${c.occupied + c.administered} occupied/administered, ${c.unrecognised} unrecognised)`;
  };
  return `<div class="year" id="year-${y.year}" data-year="${y.year}">
<h3>${y.year}</h3>
<p>1 January: ${ct("jan1")}. 31 December: ${ct("dec31")}. Any day of the year: ${ct("any")}.</p>
${changes.length ? `<h4>Changes</h4><ul>${changes.map((c) => `<li>${esc(c.date)} — ${entityLink(c.entity)}: ${esc(c.detail)}</li>`).join("")}</ul>` : "<p>No entity began, ended or changed status.</p>"}
${borders.length ? `<details><summary>${borders.length} border or capital change(s) in CShapes</summary><ul>${borders.map((c) => `<li>${esc(c.date)} — ${esc(c.detail)}</li>`).join("")}</ul></details>` : ""}
<table class="sortable filterable"><thead><tr><th>Entity</th><th>Region</th><th>1 Jan</th><th>31 Dec</th><th>Best data this year</th></tr></thead><tbody>${rows}</tbody></table>
</div>`;
}

function matrix(): string {
  const head = `<tr><th>Entity</th><th>Region</th><th title="Phone-directory products: obtainable / all">☎</th>${Array.from({ length: RANGE.to - RANGE.from + 1 }, (_, i) => `<th class="yr">${String(RANGE.from + i).slice(2)}</th>`).join("")}</tr>`;
  const body = [...entities]
    .sort((a, b) => a.region.localeCompare(b.region) || a.name.localeCompare(b.name))
    .map((e) => {
      const cells = Array.from({ length: RANGE.to - RANGE.from + 1 }, (_, i) =>
        cellHtml(e, RANGE.from + i),
      ).join("");
      const dp = findings.get(e.id)?.directories?.products ?? [];
      const dirCell = dp.length
        ? `<td class="name dir-count" data-sort="${dp.length}" title="${esc(`${dp.filter(obtainable).length} obtainable of ${dp.length} directory products`)}">${dp.filter(obtainable).length}/${dp.length}</td>`
        : `<td class="name" data-sort="0">${findings.get(e.id)?.directories?.state === "none-found" ? "·" : ""}</td>`;
      return `<tr data-region="${esc(e.region)}"><td class="name">${entityLink(e.id)}</td><td class="name" title="${esc(REGIONS[e.region])}">${esc(e.region)}</td>${dirCell}${cells}</tr>`;
    })
    .join("");
  return `<table class="matrix sortable filterable"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

function bestTable(): string {
  const rows = entities
    .map((e) => {
      const s = bestOverall(e);
      const f = findings.get(e.id);
      return `<tr data-region="${esc(e.region)}"><td>${entityLink(e.id)}</td><td>${esc(REGIONS[e.region])}</td><td>${esc(f?.status ?? "missing")}</td><td data-sort="${s ? rank(s) : -1}">${s ? `<span class="badge c-${s.detail}">${esc(s.detail)}</span>` : "—"}</td><td>${s ? `${esc(s.name)} ${badgeOf(s.id)}` : "—"}</td><td>${s ? esc(yearsText(s)) : ""}</td><td>${s ? esc(s.availability.state) : ""}</td><td>${s ? (s.verified ? "yes" : '<span class="badge unver-badge">no</span>') : ""}</td><td>${s ? link(s.availability.url, "link") : ""}</td></tr>`;
    })
    .join("");
  return `<table class="sortable filterable"><thead><tr><th>Entity</th><th>Region</th><th>Research</th><th>Best detail</th><th>Source</th><th>Years</th><th>Availability</th><th>Verified</th><th>URL</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function manualTable(): string {
  const rows: string[] = [];
  for (const e of entities) {
    const f = findings.get(e.id);
    if (!f) continue;
    for (const m of f.manual) {
      const s = f.sources.find((x) => x.id === m.source);
      rows.push(
        `<tr data-region="${esc(e.region)}"><td>${entityLink(e.id)}</td><td>${esc(s?.name ?? m.source)}</td><td>${esc(m.reason)}</td><td>${link(m.url)}</td><td>${esc(m.note)}</td></tr>`,
      );
    }
    for (const s of f.sources) {
      if (
        (s.availability.state === "manual" || s.availability.state === "account") &&
        !f.manual.some((m) => m.source === s.id)
      ) {
        rows.push(
          `<tr data-region="${esc(e.region)}"><td>${entityLink(e.id)}</td><td>${esc(s.name)}</td><td>${esc(s.availability.state)}</td><td>${link(s.availability.url)}</td><td>${esc(s.availability.method)}</td></tr>`,
        );
      }
    }
  }
  return rows.length
    ? `<table class="sortable filterable"><thead><tr><th>Entity</th><th>Source</th><th>Reason</th><th>URL</th><th>Note</th></tr></thead><tbody>${rows.join("")}</tbody></table>`
    : "<p>None recorded.</p>";
}

function gapsTable(): string {
  const rows = entities
    .map((e) => {
      let exist = 0;
      let nothing = 0;
      let unres = 0;
      let boundariesOnly = 0;
      for (let y = RANGE.from; y <= RANGE.to; y++) {
        const c = cell(e, y);
        if (c.kind === "absent") continue;
        exist++;
        if (c.kind === "nothing") nothing++;
        else if (c.kind === "unresearched") unres++;
        else if (c.source.detail === "boundaries") boundariesOnly++;
      }
      const noRoads = nothing + unres + boundariesOnly;
      return { e, exist, nothing, unres, boundariesOnly, noRoads, score: noRoads * e.weight };
    })
    .filter((r) => r.noRoads > 0)
    .sort((a, b) => b.score - a.score || a.e.name.localeCompare(b.e.name));
  return `<table class="sortable filterable"><thead><tr><th>Entity</th><th>Region</th><th>Years existing</th><th>Years without roads</th><th>…not researched</th><th>…searched, nothing</th><th>…boundaries only</th><th>Gap score</th></tr></thead><tbody>${rows
    .map(
      (r) =>
        `<tr data-region="${esc(r.e.region)}"><td>${entityLink(r.e.id)}</td><td>${esc(REGIONS[r.e.region])}</td><td>${r.exist}</td><td>${r.noRoads}</td><td>${r.unres}</td><td>${r.nothing}</td><td>${r.boundariesOnly}</td><td>${r.score.toFixed(1)}</td></tr>`,
    )
    .join("")}</tbody></table>`;
}

function entityPage(e: Entity): string {
  const f = findings.get(e.id);
  const periods = e.periods
    .map(
      (p) =>
        `<li>${esc(p.from)} – ${esc(p.to ?? "")}: ${esc(p.status)}${p.of ? ` of ${p.of === "UN" ? "the UN" : entityLink(p.of)}` : ""}</li>`,
    )
    .join("");
  const facts: [string, string][] = [
    ["Id", esc(e.id)],
    [
      "Codes",
      esc(
        [e.gwcode !== null ? `GW ${e.gwcode}` : "", e.iso2, e.iso3, e.isoNum]
          .filter(Boolean)
          .join(" · "),
      ) +
        (e.isoHistory.length
          ? ` (ISO history: ${esc(e.isoHistory.map((h) => `${h.iso3} ${h.from}–${h.to ?? ""}`).join(", "))})`
          : ""),
    ],
    ["Local names", esc(e.local.map((l) => `${l.name} [${l.lang}]`).join(" · "))],
    ["Search languages", esc(["en", ...e.langs.filter((l) => l !== "en")].join(", "))],
    [
      "Existed",
      `${esc(e.existence.from ?? "before 1980")} – ${esc(e.existence.to ?? "after 2007")}`,
    ],
    [
      "Names",
      esc(e.names.map((n) => `${n.name} (${n.from ?? "…"}–${n.to ?? "…"})`).join("; ") || "—"),
    ],
    [
      "Capitals",
      esc(e.capitals.map((c) => `${c.name} (${c.from ?? "…"}–${c.to ?? "…"})`).join("; ") || "—"),
    ],
    ["Predecessors", e.predecessors.map(entityLink).join(", ") || "—"],
    ["Successors", e.successors.map(entityLink).join(", ") || "—"],
    [
      "Wikidata",
      e.wikidata ? link(`https://www.wikidata.org/wiki/${e.wikidata}`, e.wikidata) : "—",
    ],
    ["Dates", esc(e.datesSource)],
    ["Notes", esc(e.notes ?? "—")],
  ];
  const strip = Array.from({ length: RANGE.to - RANGE.from + 1 }, (_, i) =>
    cellHtml(e, RANGE.from + i),
  ).join("");
  const sources = (f?.sources ?? [])
    .map(
      (s) =>
        `<tr class="${s.verified ? "" : "unver-row"}"><td><b>${esc(s.name)}</b> ${badgeOf(s.id)}${s.verified ? "" : ' <span class="badge unver-badge">not verified</span>'}<br><small>${esc(s.publisher)} · ${esc(s.type)} · ${esc(CHECKLIST_LABEL[s.category])}</small></td><td>${esc(yearsText(s))}</td><td><span class="badge c-${s.detail}">${esc(s.detail)}</span>${s.extent === "partial" ? `<br><small>partial: ${esc(s.extentNote ?? "")}</small>` : ""}</td><td>routing ${esc(s.routing)}<br>names ${esc(s.names)}<br>ranges ${esc(s.addressRanges)}</td><td>${esc(s.format)}<br><small>${esc(s.datum ?? "")}</small></td><td>${esc(s.availability.state)}<br>${link(s.availability.url, "link")}<br><small>${esc(s.availability.checked ?? "not checked")}: ${esc(s.availability.method)}</small></td><td>${esc(s.licence ?? "—")}</td><td>${s.evidence.map((x) => `${link(x.url, "evidence")}: ${esc(x.note)}`).join("<br>")}${s.caveats ? `<br><small>${esc(s.caveats)}</small>` : ""}<br><small>${s.verified ? "verified" : "not verified"} · languages ${esc(s.languages.join(", "))} · ${esc(s.origin.kind === "seed" ? `seed: ${s.origin.ref}` : `agent: ${s.origin.region} ${s.origin.date}`)}</small></td></tr>`,
    )
    .join("");
  const searches = (f?.searches ?? [])
    .map(
      (q) =>
        `<tr class="r-${q.result}"><td>${esc(q.date)}</td><td>${esc(q.category)}</td><td>${esc(q.language)}</td><td>${esc(q.where)}</td><td>${esc(q.query)}</td><td>${esc(q.result)}</td><td>${esc(q.note ?? "")}<br><small>${esc(q.origin.kind === "seed" ? `seed: ${q.origin.ref}` : `agent: ${q.origin.region}`)}</small></td></tr>`,
    )
    .join("");
  const checklist = CHECKLIST.map((k) => {
    const r = f?.checklist[k];
    return `<tr class="s-${r?.state ?? "not-searched"}"><td>${esc(CHECKLIST_LABEL[k])}</td><td>${esc(r?.state ?? "missing")}</td><td>${esc((r?.sources ?? []).join(", "))}</td><td>${esc(r?.note ?? "")}</td></tr>`;
  }).join("");
  return `<section class="entity" id="${anchor(e.id)}">
<p><a href="#entities">← all entities</a></p>
<h2>${esc(e.name)} <small>${esc(REGIONS[e.region])} · research ${esc(f?.status ?? "missing")}${f?.researchedBy.length ? ` by ${esc(f.researchedBy.join(", "))}` : ""}</small></h2>
${atlasBox(e)}
<table class="strip"><tr>${Array.from({ length: RANGE.to - RANGE.from + 1 }, (_, i) => `<th class="yr">${String(RANGE.from + i).slice(2)}</th>`).join("")}</tr><tr>${strip}</tr></table>
<dl>${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}<dt>Periods</dt><dd><ul>${periods}</ul></dd></dl>
<h3>Checklist</h3><table><thead><tr><th>Category</th><th>State</th><th>Sources</th><th>Note</th></tr></thead><tbody>${checklist}</tbody></table>
<h3>Sources (${f?.sources.length ?? 0})</h3>${sources ? `<table class="sources"><thead><tr><th>Source</th><th>Years</th><th>Detail</th><th>Content</th><th>Format</th><th>Availability</th><th>Licence</th><th>Evidence</th></tr></thead><tbody>${sources}</tbody></table>` : "<p>None.</p>"}
${directoriesBox(e)}
<h3>Searches (${f?.searches.length ?? 0}), including those with no result</h3>${searches ? `<table class="sortable"><thead><tr><th>Date</th><th>Category</th><th>Lang</th><th>Where</th><th>Query</th><th>Result</th><th>Note</th></tr></thead><tbody>${searches}</tbody></table>` : "<p>None.</p>"}
${f?.manual.length ? `<h3>Manual downloads (${f.manual.length})</h3><table><thead><tr><th>Source</th><th>Reason</th><th>URL</th><th>Note</th></tr></thead><tbody>${f.manual.map((m) => `<tr><td>${esc(f.sources.find((x) => x.id === m.source)?.name ?? m.source)}</td><td>${esc(m.reason)}</td><td>${link(m.url)}</td><td>${esc(m.note)}</td></tr>`).join("")}</tbody></table>` : ""}${f?.problems?.length ? `<h3>Problems: searches still failing (${f.problems.length})</h3><table><thead><tr><th>Category</th><th>Lang</th><th>Host</th><th>Query</th><th>Reason</th><th>Error</th><th>Attempts</th></tr></thead><tbody>${f.problems.map((p) => `<tr><td>${esc(p.category)}</td><td>${esc(p.language ?? "")}</td><td>${esc(p.host)}</td><td>${esc(p.query)}</td><td>${esc(reasonOf(p.error))}</td><td>${esc(p.error)}</td><td>${esc(p.attempts.join("; "))}</td></tr>`).join("")}</tbody></table>` : ""}
<p>Languages searched: ${esc(f?.languagesSearched.join(", ") || "none yet")}. ${f?.notes ? esc(f.notes) : ""}</p>
</section>`;
}

function entityIndex(): string {
  const rows = [...entities]
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((e) => {
      const f = findings.get(e.id);
      return `<tr data-region="${esc(e.region)}"><td>${entityLink(e.id)}</td><td>${esc(e.id)}</td><td>${esc(REGIONS[e.region])}</td><td>${esc(e.statusInRange.join(", "))}</td><td>${esc(e.existence.from ?? "<1980")}</td><td>${esc(e.existence.to ?? "")}</td><td>${esc(f?.status ?? "missing")}</td><td>${f?.sources.length ?? 0}</td><td>${f?.searches.length ?? 0}</td></tr>`;
    })
    .join("");
  return `<table class="sortable filterable"><thead><tr><th>Entity</th><th>Id</th><th>Region</th><th>Status in range</th><th>From</th><th>To</th><th>Research</th><th>Sources</th><th>Searches</th></tr></thead><tbody>${rows}</tbody></table>`;
}

// ------------------------------------------------------------------ problems

/** Why a search failed, from its error text. Ordered: the first match wins. */
function reasonOf(error: string): string {
  const e = error.toLowerCase();
  if (
    /challenge|anubis|cloudflare|waf|interstitial|incapsula|captcha|bot-check|pardon our|attention required/.test(
      e,
    )
  )
    return "bot challenge";
  if (/robots/.test(e) && /disallow|forbid|not queried|not fetched|not requested/.test(e))
    return "robots";
  if (/log ?in|logged|account|sign[- ]?up|register/.test(e)) return "account";
  if (/\b403\b|forbidden/.test(e)) return "403";
  if (/dns|resolve|enotfound|nxdomain|refuses connections|certificate/.test(e)) return "DNS / TLS";
  if (/time(d)? ?out|curl 28|no connection|connection failed|reset/.test(e)) return "timeout";
  if (/\b5\d\d\b|backend_error|server error/.test(e)) return "server error";
  if (/robots/.test(e)) return "robots";
  return "other";
}
const hostOf = (h: string): string =>
  h
    .split(/[\s;(]/)[0]!
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "") || h;

interface ProblemRow {
  entity: Entity;
  p: NonNullable<Findings["problems"]>[number];
  reason: string;
}
const problemRows: ProblemRow[] = [];
for (const e of entities)
  for (const p of findings.get(e.id)?.problems ?? [])
    problemRows.push({ entity: e, p, reason: reasonOf(p.error) });
const byHost = new Map<string, ProblemRow[]>();
for (const r of problemRows) {
  const h = hostOf(r.p.host);
  byHost.set(h, [...(byHost.get(h) ?? []), r]);
}
const hostsSorted = [...byHost].sort(
  (a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]),
);

function problemsSummary(): string {
  const reasons = new Map<string, number>();
  for (const r of problemRows) reasons.set(r.reason, (reasons.get(r.reason) ?? 0) + 1);
  const blocking = hostsSorted.filter(([, rows]) =>
    rows.some((r) => ["robots", "bot challenge", "403", "account"].includes(r.reason)),
  );
  return `<p>${problemRows.length} searches still fail after retries, on ${byHost.size} hosts, in ${new Set(problemRows.map((r) => r.entity.id)).size} entities. By reason: ${[
    ...reasons,
  ]
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${esc(k)} ${n}`)
    .join(", ")}.</p>
<p><b>Hosts that blocked automated access</b> (robots.txt, a bot challenge, a 403 or a login): ${blocking.map(([h, rows]) => `${esc(h)} (${[...new Set(rows.map((r) => r.reason))].join(", ")}; ${rows.length})`).join("; ")}.</p>
<table class="sortable filterable"><thead><tr><th>Host</th><th>Reasons</th><th>Problems</th><th>Entities</th></tr></thead><tbody>${hostsSorted
    .map(
      ([h, rows]) =>
        `<tr><td><a href="#host-${esc(h.replace(/[^A-Za-z0-9]/g, "_"))}">${esc(h)}</a></td><td>${esc([...new Set(rows.map((r) => r.reason))].join(", "))}</td><td>${rows.length}</td><td>${new Set(rows.map((r) => r.entity.id)).size}</td></tr>`,
    )
    .join("")}</tbody></table>`;
}

function problemsDetail(): string {
  return hostsSorted
    .map(([h, rows]) => {
      const ents = [...new Set(rows.map((r) => r.entity.id))].sort((a, b) =>
        byId.get(a)!.name.localeCompare(byId.get(b)!.name),
      );
      const body = ents
        .flatMap((id) => rows.filter((r) => r.entity.id === id))
        .map(
          (r) =>
            `<tr data-region="${esc(r.entity.region)}"><td>${entityLink(r.entity.id)}</td><td>${esc(r.p.category)}</td><td>${esc(r.p.language ?? "")}</td><td>${esc(r.p.query)}</td><td>${esc(r.reason)}</td><td>${esc(r.p.error)}</td><td><small>${esc(r.p.attempts.join("; "))}</small></td></tr>`,
        )
        .join("");
      return `<details id="host-${esc(h.replace(/[^A-Za-z0-9]/g, "_"))}"><summary><b>${esc(h)}</b>: ${rows.length} problem(s), ${ents.length} entit${ents.length === 1 ? "y" : "ies"} (${esc([...new Set(rows.map((r) => r.reason))].join(", "))})</summary><table class="filterable"><thead><tr><th>Entity</th><th>Category</th><th>Lang</th><th>Query</th><th>Reason</th><th>Error</th><th>Attempts</th></tr></thead><tbody>${body}</tbody></table></details>`;
    })
    .join("\n");
}

const RELATED = `<ul>
<li><b>CD-ROM catalogue</b> (PR #2488, <code>docs/superpowers/specs/2026-11-24-atlas-cdrom-map-catalogue.md</code> and <code>docs/superpowers/specs/atlas-cdrom-catalogue/</code>): 595 rows of map products on disc, 1984–2008, about 205 with a verified Internet Archive image. The regional agents folded its rows into each entity's <i>commercial</i> and <i>archive</i> categories (sources whose origin names a catalogue file).</li>
<li><b>Commercial atlases and the MapPoint decode</b> (PR #2487, <code>docs/superpowers/specs/2026-11-24-atlas-commercial-atlases.md</code>, <code>scripts/atlas/mappoint/</code>): Microsoft's <code>.mad</code> format is decoded. MapPoint Europe 2006 (streets in 16 countries, NAVTEQ 2005) reads completely; Expedia Streets 98 (US, 1997 data) decodes completely and is Atlas's next US edition; Streets &amp; Trips 2005 and 2009 read with the same decoder. Those sources say "Decoded" in their caveats.</li>
<li><b>The US editions Atlas already ships</b>: 1980 GBF/DIME city maps, TIGER/Line 1992–2006 vintages and every shapefile year from 2007, and the NHPN major-road gap years (see the United States page).</li>
<li><b>Manual downloads</b>: <code>docs/superpowers/specs/atlas-manual-downloads.json</code> and its generated <code>.md</code> list every item a person must fetch, with NAS destinations.</li>
</ul>`;

// ------------------------------------------------------------------ page

const filterBar = `<div class="filters"><input type="search" placeholder="Filter rows…" class="f-text"> <select class="f-region"><option value="">All regions</option>${Object.entries(
  REGIONS,
)
  .map(([k, v]) => `<option value="${k}">${esc(v)}</option>`)
  .join("")}</select></div>`;

const textFilterBar = `<div class="filters"><input type="search" placeholder="Filter rows…" class="f-text"></div>`;

const statusCounts = new Map<string, number>();
for (const f of findings.values())
  statusCounts.set(f.status, (statusCounts.get(f.status) ?? 0) + 1);
const anyCounts = years.map((y) => y.any.length);

const CSS = `
body{font:14px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;margin:0;color:#1d1d1f;background:#fbfbfa}
header,main{max-width:1500px;margin:0 auto;padding:0 20px}
header{border-bottom:1px solid #ddd;padding-top:12px}
h1{font-size:22px;margin:.3em 0}h2{font-size:19px;margin-top:1.6em}h3{font-size:16px}
nav a{margin-right:14px}
table{border-collapse:collapse;margin:.5em 0 1.5em;font-size:13px}
th,td{border:1px solid #ddd;padding:3px 6px;text-align:left;vertical-align:top}
th{background:#f0f0ee;position:sticky;top:0}
table.sortable th{cursor:pointer}
table.sortable th:after{content:" ↕";color:#bbb}
.matrix td,.strip td{width:22px;min-width:22px;padding:2px 0;text-align:center;font-size:11px}
.matrix td.name{width:auto;text-align:left;padding:2px 6px;white-space:nowrap;font-size:12px}
.matrix td{height:16px;line-height:16px}
th.yr{font-weight:normal;font-size:11px;padding:2px}
.c-street{background:#1f7a3a;color:#fff}.c-roads{background:#7bc47f}.c-boundaries{background:#f2d675}
.c-none{background:#eee}.c-nothing{background:#fff;color:#c33}.c-absent{background:#d6d6d6}
.c-unres{background:repeating-linear-gradient(45deg,#fff,#fff 3px,#e3e3e3 3px,#e3e3e3 6px)}
td.a-manual,td.a-account{outline:2px solid #d07b00;outline-offset:-3px}
td.a-lost{outline:2px dashed #b00;outline-offset:-3px}
td.a-local{outline:2px solid #1f7a3a;outline-offset:-3px}
td.a-unknown{opacity:.75}
td.unver{font-style:italic;background-image:repeating-linear-gradient(135deg,transparent,transparent 4px,rgba(255,255,255,.45) 4px,rgba(255,255,255,.45) 6px)}
.unver-badge{background:#fde2e1;color:#8a1c1c;border:1px solid #e9a5a2}
tr.unver-row td{background:#fff8f7}
details{border-top:1px solid #eee;padding:2px 0}
.badge{display:inline-block;padding:0 6px;border-radius:3px;font-size:12px}
.legend span{display:inline-block;margin-right:12px}
.legend i{display:inline-block;width:18px;height:14px;vertical-align:middle;margin-right:4px;border:1px solid #ccc}
.year{display:none}.year.active{display:block}
.entity{display:none;border-top:2px solid #333;margin-top:2em}.entity:target{display:block}
dl{display:grid;grid-template-columns:150px 1fr;gap:2px 12px}dt{font-weight:600}dd{margin:0}dd ul{margin:0;padding-left:18px}
.filters{margin:.5em 0}.filters input{width:260px;padding:3px}
tr.r-none td,tr.r-blocked td{color:#666}
tr.s-not-searched td{color:#999}
small{color:#555}
.in-atlas{position:relative;box-shadow:inset 0 0 0 2px #0a3d91;font-weight:700}
.ia-staged{box-shadow:inset 0 0 0 2px #0a3d91;outline:0}.ia-decoded{box-shadow:inset 0 0 0 1px #8aa4d6}
.star{position:absolute;right:0;top:-3px;font-size:10px;line-height:10px;color:#0a3d91;background:#fff;border-radius:3px}
.ia-published .star,.ia-staged .star{text-shadow:0 0 1px #fff}
.legend i.in-atlas{background:#fff}
.atlas-badge{display:inline-block;padding:0 6px;border-radius:3px;font-size:11px;border:1px solid transparent}
.ab-shipped,.as-published{background:#d9ecff;color:#0a3d91;border-color:#9cc3ef}
.ab-staged,.as-staged{background:#fff1c9;color:#7a5200;border-color:#ebcf7a}
.ab-decoded,.as-decoded-not-built,.as-built-not-published{background:#efe3fb;color:#5a2a86;border-color:#cdb1e8}
.ab-researched,.as-researched-only{background:#eee;color:#555;border-color:#ccc}
.atlas-box{border:2px solid #0a3d91;background:#f3f8ff;padding:6px 10px;margin:.6em 0 1em}
.atlas-box.ab-none{border-color:#bbb;background:#f6f6f4;color:#555}
.atlas-box table{margin:.4em 0}
.ft{text-align:center;font-size:15px;min-width:28px;white-space:nowrap}
.ft-yes{color:#1f7a3a}.ft-partial{color:#b06a00}.ft-no{color:#b00}.ft-na{color:#aaa}
.atlas-table td small{color:#555}
details{margin:.5em 0}
td.has-dir{box-shadow:inset 0 -3px 0 #8a2be2}
.in-atlas.has-dir{box-shadow:inset 0 0 0 2px #0a3d91,inset 0 -4px 0 #8a2be2}
.has-dir-key{border-bottom:3px solid #8a2be2}
.dir-count{font-size:11px;color:#5a2a86}
.dir-table td{font-size:12px}
.dl-residential{color:#8a1c1c}.dl-mixed{color:#7a5200}
`;

const JS = `
document.querySelectorAll("table.sortable").forEach(function(t){
  t.querySelectorAll("thead th").forEach(function(th,i){
    var asc=true;
    th.addEventListener("click",function(){
      var tb=t.tBodies[0];var rows=Array.prototype.slice.call(tb.rows);
      rows.sort(function(a,b){
        var x=a.cells[i],y=b.cells[i];if(!x||!y)return 0;
        var u=x.getAttribute("data-sort")||x.textContent.trim(),v=y.getAttribute("data-sort")||y.textContent.trim();
        var n=parseFloat(u),m=parseFloat(v);
        var r=(!isNaN(n)&&!isNaN(m))?n-m:u.localeCompare(v);
        return asc?r:-r;});
      asc=!asc;rows.forEach(function(r){tb.appendChild(r);});
    });
  });
});
document.querySelectorAll(".filters").forEach(function(bar){
  var scope=bar.parentElement;var text=bar.querySelector(".f-text");var region=bar.querySelector(".f-region")||{value:"",addEventListener:function(){}};
  function run(){var q=text.value.toLowerCase();var r=region.value;
    scope.querySelectorAll("table.filterable tbody tr").forEach(function(tr){
      var ok=(!q||tr.textContent.toLowerCase().indexOf(q)>=0)&&(!r||tr.getAttribute("data-region")===r);
      tr.style.display=ok?"":"none";});}
  text.addEventListener("input",run);region.addEventListener("change",run);
});
var sel=document.getElementById("year-select");
function showYear(y){document.querySelectorAll(".year").forEach(function(d){d.classList.toggle("active",d.getAttribute("data-year")===y);});}
sel.addEventListener("change",function(){showYear(sel.value);});showYear(sel.value);
`;

const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Atlas world census of digital map data, ${RANGE.from}–${RANGE.to}</title>
<style>${CSS}</style><noscript><style>.year{display:block}</style></noscript></head>
<body>
<header>
<h1>World census of digital map data, ${RANGE.from}–${RANGE.to}</h1>
<p>${entities.length} entities (sovereign states, dependencies, occupied/administered territories and a few unrecognised states); ${Math.min(...anyCounts)}–${Math.max(...anyCounts)} existed in any one year. Research: ${[...statusCounts].map(([s, n]) => `${esc(s)} ${n}`).join(", ")}. No OpenStreetMap data.</p>
<nav><a href="#atlas">In Atlas</a><a href="#atlas-gaps">Gaps in Atlas</a><a href="#years">Years</a><a href="#matrix">Coverage matrix</a><a href="#directories">Phone directories</a><a href="#best">Best source</a><a href="#manual">Manual downloads</a><a href="#gaps">Biggest gaps</a><a href="#problems">Problems</a><a href="#related">Related surveys</a><a href="#entities">Entities</a></nav>
</header>
<main>
<h2 id="legend">Legend</h2>
<p class="legend"><span><i class="c-street"></i>street</span><span><i class="c-roads"></i>major roads</span><span><i class="c-boundaries"></i>boundaries only</span><span><i class="c-nothing"></i>searched, nothing</span><span><i class="c-unres"></i>not yet researched</span><span><i class="c-absent"></i>did not exist</span><span><i class="in-atlas ia-published"></i>★ in Atlas (published)</span><span><i class="in-atlas ia-staged"></i>☆ staged</span><span><i class="in-atlas ia-decoded"></i>◇ decoded, not built</span><span><i class="c-nothing has-dir"></i>☎ a business or mixed phone directory covers the year</span></p>
<p>Letters: D downloadable · M manual (robots, challenge or by hand; orange frame) · A account (orange frame) · L lost (red dashed) · ? unknown. ½ = partial extent. * = the best source that year is <b>not verified</b> for this entity (shown dimmed and italic; such sources carry a "not verified" badge on entity pages). r = a later database cut back to that date (retro-filter), not a period edition. A cell shows the best source covering that year: highest detail, then national over partial, then the easiest to get. Sources whose years have an unknown basis and are not verified are listed on entity pages but do not colour the matrix.</p>

<h2 id="atlas">In Atlas</h2>
${atlasSection()}

<h2 id="atlas-gaps">Gaps in Atlas</h2>
${atlasGaps()}

<h2 id="years">Year by year</h2>
<p><label>Year <select id="year-select">${years.map((y) => `<option value="${y.year}">${y.year}</option>`).join("")}</select></label></p>
<div>${filterBar}${years.map(yearSection).join("\n")}</div>

<h2 id="matrix">Coverage matrix (entity × year)</h2>
<div>${filterBar}${matrix()}</div>

<h2 id="directories">Phone directories</h2>
${directoriesSection()}

<h2 id="best">Best source per entity</h2>
<div>${filterBar}${bestTable()}</div>

<h2 id="manual">Manual-download list</h2>
<p>Sources that robots.txt, a bot challenge, an account or size keep from automated fetching.</p>
<div>${filterBar}${manualTable()}</div>

<h2 id="problems">Problems: searches still failing</h2>
<p>Each is a search a regional agent retried and could not run. They never count toward an entity being complete. Grouped by host, then by entity; the reason is read from the recorded error.</p>
<div>${filterBar}${problemsSummary()}${problemsDetail()}</div>

<h2 id="related">Related surveys</h2>
${RELATED}

<h2 id="gaps">Biggest gaps</h2>
<p>Years an entity existed without a road-level source, weighted by research weight (sovereign 1, data-rich nations 2.5, dependencies 0.4, unrecognised 0.3).</p>
<div>${filterBar}${gapsTable()}</div>

<h2 id="entities">Entities</h2>
<div>${filterBar}${entityIndex()}</div>
<details><summary>Territories deliberately excluded (${meta.excluded.length})</summary><ul>${meta.excluded.map((x) => `<li>${esc(x.name)}: ${esc(x.reason)}</li>`).join("")}</ul></details>

${entities.map(entityPage).join("\n")}
</main>
<script>${JS}</script>
</body></html>
`;

writeFileSync(join(HERE, "report.html"), html);
console.log(
  `report.html: ${(html.length / 1e6).toFixed(2)} MB, ${entities.length} entities, ${findings.size} findings files`,
);
