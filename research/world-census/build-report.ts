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
import {
  CHECKLIST,
  CHECKLIST_LABEL,
  RANGE,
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
  downloadable: "D",
  manual: "M",
  account: "A",
  unknown: "?",
  lost: "L",
};
function cellHtml(e: Entity, y: number): string {
  const c = cell(e, y);
  if (c.kind === "absent") return `<td class="c-absent" title="did not exist"></td>`;
  if (c.kind === "unresearched")
    return `<td class="c-unres" title="${y}: not yet researched"></td>`;
  if (c.kind === "nothing")
    return `<td class="c-nothing" title="${y}: searched, nothing found">·</td>`;
  const s = c.source;
  const title = `${y}: ${s.name} — ${s.detail}${s.extent === "partial" ? " (partial)" : ""}, ${s.availability.state}`;
  const retro = s.years.some((r) => r.from <= y && y <= r.to && r.basis === "retro-filter");
  return `<td class="c-${s.detail} a-${s.availability.state}${s.extent === "partial" ? " partial" : ""}" title="${esc(title)}${retro ? " (retro-filtered)" : ""}">${AV_LETTER[s.availability.state]}${s.extent === "partial" ? "½" : ""}${retro ? "r" : ""}</td>`;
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
          ? `<span class="badge c-${c.source.detail}">${esc(c.source.detail)}</span> ${esc(c.source.name)}`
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
  const head = `<tr><th>Entity</th><th>Region</th>${Array.from({ length: RANGE.to - RANGE.from + 1 }, (_, i) => `<th class="yr">${String(RANGE.from + i).slice(2)}</th>`).join("")}</tr>`;
  const body = [...entities]
    .sort((a, b) => a.region.localeCompare(b.region) || a.name.localeCompare(b.name))
    .map((e) => {
      const cells = Array.from({ length: RANGE.to - RANGE.from + 1 }, (_, i) =>
        cellHtml(e, RANGE.from + i),
      ).join("");
      return `<tr data-region="${esc(e.region)}"><td class="name">${entityLink(e.id)}</td><td class="name" title="${esc(REGIONS[e.region])}">${esc(e.region)}</td>${cells}</tr>`;
    })
    .join("");
  return `<table class="matrix sortable filterable"><thead>${head}</thead><tbody>${body}</tbody></table>`;
}

function bestTable(): string {
  const rows = entities
    .map((e) => {
      const s = bestOverall(e);
      const f = findings.get(e.id);
      return `<tr data-region="${esc(e.region)}"><td>${entityLink(e.id)}</td><td>${esc(REGIONS[e.region])}</td><td>${esc(f?.status ?? "missing")}</td><td data-sort="${s ? rank(s) : -1}">${s ? `<span class="badge c-${s.detail}">${esc(s.detail)}</span>` : "—"}</td><td>${s ? esc(s.name) : "—"}</td><td>${s ? esc(yearsText(s)) : ""}</td><td>${s ? esc(s.availability.state) : ""}</td><td>${s ? link(s.availability.url, "link") : ""}</td></tr>`;
    })
    .join("");
  return `<table class="sortable filterable"><thead><tr><th>Entity</th><th>Region</th><th>Research</th><th>Best detail</th><th>Source</th><th>Years</th><th>Availability</th><th>URL</th></tr></thead><tbody>${rows}</tbody></table>`;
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
        `<tr><td><b>${esc(s.name)}</b><br><small>${esc(s.publisher)} · ${esc(s.type)} · ${esc(CHECKLIST_LABEL[s.category])}</small></td><td>${esc(yearsText(s))}</td><td><span class="badge c-${s.detail}">${esc(s.detail)}</span>${s.extent === "partial" ? `<br><small>partial: ${esc(s.extentNote ?? "")}</small>` : ""}</td><td>routing ${esc(s.routing)}<br>names ${esc(s.names)}<br>ranges ${esc(s.addressRanges)}</td><td>${esc(s.format)}<br><small>${esc(s.datum ?? "")}</small></td><td>${esc(s.availability.state)}<br>${link(s.availability.url, "link")}<br><small>${esc(s.availability.checked ?? "not checked")}: ${esc(s.availability.method)}</small></td><td>${esc(s.licence ?? "—")}</td><td>${s.evidence.map((x) => `${link(x.url, "evidence")}: ${esc(x.note)}`).join("<br>")}${s.caveats ? `<br><small>${esc(s.caveats)}</small>` : ""}<br><small>${s.verified ? "verified" : "not verified"} · languages ${esc(s.languages.join(", "))} · ${esc(s.origin.kind === "seed" ? `seed: ${s.origin.ref}` : `agent: ${s.origin.region} ${s.origin.date}`)}</small></td></tr>`,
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
<table class="strip"><tr>${Array.from({ length: RANGE.to - RANGE.from + 1 }, (_, i) => `<th class="yr">${String(RANGE.from + i).slice(2)}</th>`).join("")}</tr><tr>${strip}</tr></table>
<dl>${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}<dt>Periods</dt><dd><ul>${periods}</ul></dd></dl>
<h3>Checklist</h3><table><thead><tr><th>Category</th><th>State</th><th>Sources</th><th>Note</th></tr></thead><tbody>${checklist}</tbody></table>
<h3>Sources (${f?.sources.length ?? 0})</h3>${sources ? `<table class="sources"><thead><tr><th>Source</th><th>Years</th><th>Detail</th><th>Content</th><th>Format</th><th>Availability</th><th>Licence</th><th>Evidence</th></tr></thead><tbody>${sources}</tbody></table>` : "<p>None.</p>"}
<h3>Searches (${f?.searches.length ?? 0}), including those with no result</h3>${searches ? `<table class="sortable"><thead><tr><th>Date</th><th>Category</th><th>Lang</th><th>Where</th><th>Query</th><th>Result</th><th>Note</th></tr></thead><tbody>${searches}</tbody></table>` : "<p>None.</p>"}
${f?.manual.length ? `<h3>Manual downloads (${f.manual.length})</h3><table><thead><tr><th>Source</th><th>Reason</th><th>URL</th><th>Note</th></tr></thead><tbody>${f.manual.map((m) => `<tr><td>${esc(f.sources.find((x) => x.id === m.source)?.name ?? m.source)}</td><td>${esc(m.reason)}</td><td>${link(m.url)}</td><td>${esc(m.note)}</td></tr>`).join("")}</tbody></table>` : ""}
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

// ------------------------------------------------------------------ page

const filterBar = `<div class="filters"><input type="search" placeholder="Filter rows…" class="f-text"> <select class="f-region"><option value="">All regions</option>${Object.entries(
  REGIONS,
)
  .map(([k, v]) => `<option value="${k}">${esc(v)}</option>`)
  .join("")}</select></div>`;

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
td.a-unknown{opacity:.75}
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
details{margin:.5em 0}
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
  var scope=bar.parentElement;var text=bar.querySelector(".f-text");var region=bar.querySelector(".f-region");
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
<nav><a href="#years">Years</a><a href="#matrix">Coverage matrix</a><a href="#best">Best source</a><a href="#manual">Manual downloads</a><a href="#gaps">Biggest gaps</a><a href="#entities">Entities</a></nav>
</header>
<main>
<h2 id="legend">Legend</h2>
<p class="legend"><span><i class="c-street"></i>street</span><span><i class="c-roads"></i>major roads</span><span><i class="c-boundaries"></i>boundaries only</span><span><i class="c-nothing"></i>searched, nothing</span><span><i class="c-unres"></i>not yet researched</span><span><i class="c-absent"></i>did not exist</span></p>
<p>Letters: D downloadable · M manual (robots, challenge or by hand; orange frame) · A account (orange frame) · L lost (red dashed) · ? unknown. ½ = partial extent. r = a later database cut back to that date (retro-filter), not a period edition. A cell shows the best source covering that year: highest detail, then national over partial, then the easiest to get. Sources whose years have an unknown basis and are not verified are listed on entity pages but do not colour the matrix.</p>

<h2 id="years">Year by year</h2>
<p><label>Year <select id="year-select">${years.map((y) => `<option value="${y.year}">${y.year}</option>`).join("")}</select></label></p>
<div>${filterBar}${years.map(yearSection).join("\n")}</div>

<h2 id="matrix">Coverage matrix (entity × year)</h2>
<div>${filterBar}${matrix()}</div>

<h2 id="best">Best source per entity</h2>
<div>${filterBar}${bestTable()}</div>

<h2 id="manual">Manual-download list</h2>
<p>Sources that robots.txt, a bot challenge, an account or size keep from automated fetching.</p>
<div>${filterBar}${manualTable()}</div>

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
