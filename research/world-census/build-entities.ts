/**
 * Builds entities.json and years.json from the downloaded sources plus
 * curation.ts. The downloads stay outside the repository (see SOURCES in
 * PROTOCOL.md for URLs and sha256s):
 *
 *   bun research/world-census/build-entities.ts \
 *     --cshapes <CShapes-2.0.geojson> --gw <dir with iisystem.dat, microstatessystem.dat> \
 *     --ne <ne_10m_admin_0_countries.geojson>
 *
 * It asserts the year invariants (Dec 31 of Y = Jan 1 of Y+1 apart from
 * 1 January changes; Jan 1 + the year's changes = Dec 31; ids resolve) and
 * exits non-zero when one fails.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  CAPITALS,
  DEPENDENT,
  EXCLUDED,
  SOVEREIGN,
  UNRECOGNISED,
  type Curated,
  type Status,
} from "./curation.ts";
import { RANGE, type Entity, type Period, type Year, type YearChange } from "./types.ts";

const HERE = dirname(new URL(import.meta.url).pathname);
const RANGE_START = `${RANGE.from}-01-01`;
const RANGE_END = `${RANGE.to}-12-31`;

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? process.argv[i + 1] : undefined;
  if (!v) throw new Error(`missing --${name}`);
  return v;
}

const pad = (n: number): string => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number): string => `${y}-${pad(m)}-${pad(d)}`;
function addDays(date: string, n: number): string {
  const t = new Date(`${date}T00:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}
const within = (d: string, from: string | null, to: string | null): boolean =>
  (from === null || d >= from) && (to === null || d <= to);

// ------------------------------------------------------------------ sources

interface GwRow {
  code: number;
  name: string;
  from: string;
  to: string | null;
}

function readGw(path: string): GwRow[] {
  // Latin-1 files; names are only used in messages.
  const text = new TextDecoder("latin1").decode(readFileSync(path));
  return text
    .split("\n")
    .filter((l) => l.trim())
    .map((line) => {
      const [code, , name, s, e] = line.split("\t");
      const d = (v: string | undefined): string => {
        const [dd, mm, yy] = (v ?? "").trim().split(":");
        return `${yy}-${mm}-${dd}`;
      };
      const to = d(e);
      // The lists end every surviving state on 31:12:2017 (their last update).
      return {
        code: Number(code),
        name: name ?? "",
        from: d(s),
        to: to === "2017-12-31" ? null : to,
      };
    });
}

interface CsRow {
  cntry_name: string;
  gwcode: number;
  capname: string;
  area: number;
  gwsyear: number;
  gwsmonth: number;
  gwsday: number;
  gweyear: number;
  gwemonth: number;
  gweday: number;
}

interface NeProps {
  TYPE: string;
  ADMIN: string;
  ISO_A2: string;
  ISO_A3: string;
  ADM0_A3: string;
  WIKIDATAID: string;
}

function features<T>(path: string): T[] {
  const json = JSON.parse(readFileSync(path, "utf8")) as { features: { properties: T }[] };
  return json.features.map((f) => f.properties);
}

// ------------------------------------------------------------------ build

const gw = [
  ...readGw(join(arg("gw"), "iisystem.dat")),
  ...readGw(join(arg("gw"), "microstatessystem.dat")),
];
const cshapes = features<CsRow>(arg("cshapes"));
const ne = features<NeProps>(arg("ne"));

const curated: Curated[] = [...SOVEREIGN, ...DEPENDENT, ...UNRECOGNISED];
const ids = new Set<string>();
for (const c of curated) {
  if (ids.has(c.id)) throw new Error(`duplicate id ${c.id}`);
  ids.add(c.id);
}

function periodsFor(c: Curated): {
  periods: Period[];
  existence: { from: string | null; to: string | null };
  source: string;
} {
  if (c.periods) {
    const realFrom = c.periods[0]!.from;
    const periods = c.periods.map((p) => ({
      ...p,
      from: p.from < RANGE_START ? RANGE_START : p.from,
    }));
    const last = periods[periods.length - 1]!;
    return {
      periods,
      existence: { from: realFrom === RANGE_START ? null : realFrom, to: last.to },
      source:
        c.gw !== null && c.periods.some((p) => p.status === "sovereign")
          ? "curated periods (Gleditsch–Ward dates overridden or extended; see notes)"
          : "curated periods",
    };
  }
  const rows = gw.filter(
    (r) => r.code === c.gw && (r.to === null || r.to >= RANGE_START) && r.from <= RANGE_END,
  );
  if (rows.length !== 1)
    throw new Error(
      `${c.id}: expected one Gleditsch–Ward row in range for ${c.gw}, got ${rows.length}`,
    );
  const row = rows[0]!;
  let from = row.from;
  let to = row.to;
  if (c.window) {
    if (c.window.from > from) from = c.window.from;
    if (c.window.to !== null && (to === null || c.window.to < to)) to = c.window.to;
  }
  const clippedFrom = from < RANGE_START ? RANGE_START : from;
  return {
    periods: [{ from: clippedFrom, to, status: "sovereign" }],
    existence: { from: from < RANGE_START ? null : from, to },
    source: c.window
      ? "Gleditsch–Ward system dates, split at the window in curation.ts"
      : "Gleditsch–Ward system dates",
  };
}

function csRowsFor(
  c: Curated,
  existence: { from: string | null; to: string | null },
): Entity["cshapes"] {
  if (c.gw === null) return [];
  return cshapes
    .filter((r) => r.gwcode === c.gw)
    .map((r) => ({
      name: r.cntry_name,
      from: iso(r.gwsyear, r.gwsmonth, r.gwsday),
      // CShapes marks surviving rows as ending 2019-12-31.
      to: iso(r.gweyear, r.gwemonth, r.gweday),
      capital: r.capname,
      areaKm2: r.area,
    }))
    .filter((r) => r.to >= RANGE_START && r.from <= RANGE_END)
    .filter(
      (r) =>
        (existence.to === null || r.from <= existence.to) &&
        (existence.from === null || r.to >= existence.from),
    )
    .sort((a, b) => a.from.localeCompare(b.from));
}

function capitalsFrom(rows: Entity["cshapes"], end: string | null): Entity["capitals"] {
  const out: Entity["capitals"] = [];
  for (const r of rows) {
    const prev = out[out.length - 1];
    if (prev && prev.name === r.capital) {
      prev.to = r.to >= "2019-12-31" ? null : r.to;
      continue;
    }
    if (prev) prev.to = addDays(r.from, -1);
    out.push({
      name: r.capital,
      from: out.length ? r.from : null,
      to: r.to >= "2019-12-31" ? null : r.to,
    });
  }
  const last = out[out.length - 1];
  if (last && end !== null && (last.to === null || last.to > end)) last.to = end;
  return out;
}

const neByIso3 = new Map<string, NeProps>();
for (const p of ne) {
  for (const k of [p.ISO_A3, p.ADM0_A3]) if (k && k !== "-99") neByIso3.set(k, p);
}

const entities: Entity[] = curated.map((c) => {
  const { periods, existence, source } = periodsFor(c);
  const cs = csRowsFor(c, existence);
  // Wikidata ids are today's; only attach them to entities that still exist.
  const neRow = existence.to === null && c.iso3 ? neByIso3.get(c.iso3) : undefined;
  const statuses = [
    ...new Set(
      periods
        .filter((p) => p.from <= RANGE_END && (p.to === null || p.to >= RANGE_START))
        .map((p) => p.status),
    ),
  ];
  const weight = statuses.includes("sovereign")
    ? 1 + (c.rich ? 1.5 : 0)
    : statuses.includes("unrecognised")
      ? 0.3
      : 0.4;
  return {
    id: c.id,
    gwcode: c.gw,
    iso2: c.iso2,
    iso3: c.iso3,
    isoNum: c.isoNum,
    isoHistory: c.isoHistory ?? [],
    wikidata: neRow?.WIKIDATAID ?? null,
    name: c.name,
    names: c.names ?? [],
    local: c.local.map(([lang, name]) => ({ lang, name })),
    langs: c.langs,
    region: c.region,
    periods,
    existence,
    statusInRange: statuses,
    capitals: c.capitals ?? CAPITALS[c.id] ?? capitalsFrom(cs, existence.to),
    predecessors: c.predecessors ?? [],
    successors: c.successors ?? [],
    cshapes: cs,
    datesSource: source,
    weight,
    notes: c.notes ?? null,
  };
});

// ------------------------------------------------------------------ checks

const errors: string[] = [];
const byId = new Map(entities.map((e) => [e.id, e]));
for (const e of entities) {
  if (!e.capitals.length) errors.push(`${e.id}: no capital`);
  for (const p of e.predecessors)
    if (!byId.get(p)?.successors.includes(e.id))
      errors.push(`${e.id}: predecessor ${p} does not list it as a successor`);
  for (const s of e.successors)
    if (!byId.get(s)?.predecessors.includes(e.id))
      errors.push(`${e.id}: successor ${s} does not list it as a predecessor`);
  for (const r of [...e.predecessors, ...e.successors])
    if (!byId.has(r)) errors.push(`${e.id}: unknown predecessor/successor ${r}`);
  for (const p of e.periods)
    if (p.of && p.of !== "UN" && !byId.has(p.of)) errors.push(`${e.id}: unknown 'of' ${p.of}`);
  for (let i = 1; i < e.periods.length; i++) {
    const prev = e.periods[i - 1]!;
    if (prev.to === null || addDays(prev.to, 1) !== e.periods[i]!.from)
      errors.push(`${e.id}: periods are not contiguous`);
  }
}

// Every inhabited Natural Earth non-sovereign unit is either an entity or excluded on purpose.
const known = new Set(entities.flatMap((e) => [e.iso3, e.iso2].filter((v): v is string => !!v)));
const excludedNames = EXCLUDED.map((x) => x.name.toLowerCase()).join(" | ");
const unmatchedNe = ne
  .filter((p) => p.TYPE !== "Sovereign country")
  .filter((p) => !known.has(p.ISO_A3) && !known.has(p.ADM0_A3) && !known.has(p.ISO_A2))
  .filter((p) => !entities.some((e) => e.name === p.ADMIN))
  .filter((p) => !excludedNames.includes(p.ADMIN.toLowerCase().split(" ")[0] ?? ""))
  .map((p) => `${p.ADMIN} (${p.TYPE})`);

// ------------------------------------------------------------------ years

function statusOn(e: Entity, date: string): Period | undefined {
  return e.periods.find((p) => within(date, p.from, p.to));
}

const years: Year[] = [];
for (let y = RANGE.from; y <= RANGE.to; y++) {
  const jan1Date = `${y}-01-01`;
  const dec31Date = `${y}-12-31`;
  const jan1 = entities.filter((e) => statusOn(e, jan1Date)).map((e) => e.id);
  const dec31 = entities.filter((e) => statusOn(e, dec31Date)).map((e) => e.id);
  const any = entities
    .filter((e) =>
      e.periods.some((p) => p.from <= dec31Date && (p.to === null || p.to >= jan1Date)),
    )
    .map((e) => e.id);
  const changes: YearChange[] = [];
  for (const e of entities) {
    const ex = e.existence;
    if (ex.from && ex.from.startsWith(`${y}-`))
      changes.push({
        date: ex.from,
        entity: e.id,
        kind: "begins",
        detail: `${e.name} begins (${e.periods[0]!.status})`,
      });
    if (ex.to && addDays(ex.to, 1).startsWith(`${y}-`))
      changes.push({
        date: addDays(ex.to, 1),
        entity: e.id,
        kind: "ends",
        detail: `${e.name} ends (last day ${ex.to})`,
      });
    for (let i = 1; i < e.periods.length; i++) {
      const p = e.periods[i]!;
      if (p.from.startsWith(`${y}-`)) {
        const prev = e.periods[i - 1]!;
        changes.push({
          date: p.from,
          entity: e.id,
          kind: "status",
          detail: `${e.name}: ${prev.status}${prev.of ? ` of ${prev.of}` : ""} → ${p.status}${p.of ? ` of ${p.of}` : ""}`,
        });
      }
    }
    for (let i = 1; i < e.cshapes.length; i++) {
      const r = e.cshapes[i]!;
      if (r.from.startsWith(`${y}-`))
        changes.push({
          date: r.from,
          entity: e.id,
          kind: "border",
          detail: `${e.name}: CShapes border or capital change (capital ${r.capital}, ${Math.round(r.areaKm2).toLocaleString("en")} km²)`,
        });
    }
    for (const n of e.names)
      if (n.from && n.from.startsWith(`${y}-`))
        changes.push({
          date: n.from,
          entity: e.id,
          kind: "name",
          detail: `${e.name}: name becomes ${n.name}`,
        });
  }
  changes.sort((a, b) => a.date.localeCompare(b.date) || a.entity.localeCompare(b.entity));

  // Invariant: Jan 1 + existence changes dated after Jan 1 = Dec 31.
  const set = new Set(jan1);
  for (const ch of changes) {
    if (ch.date === jan1Date) continue;
    if (ch.kind === "begins") set.add(ch.entity);
    if (ch.kind === "ends") set.delete(ch.entity);
  }
  // An entity that begins and ends inside one year is in `any` only.
  const derived = [...set].sort();
  const want = [...dec31].sort();
  if (derived.join() !== want.join())
    errors.push(
      `${y}: Jan 1 + changes ≠ Dec 31 (${derived.filter((x) => !want.includes(x)).join(",")} / ${want.filter((x) => !derived.includes(x)).join(",")})`,
    );

  const count = (list: string[]): Record<Status | "total", number> => {
    const c: Record<Status | "total", number> = {
      sovereign: 0,
      dependency: 0,
      occupied: 0,
      administered: 0,
      unrecognised: 0,
      total: list.length,
    };
    const date = list === jan1 ? jan1Date : list === dec31 ? dec31Date : null;
    for (const id of list) {
      const e = byId.get(id)!;
      const p = date
        ? statusOn(e, date)!
        : e.periods.find((q) => q.from <= dec31Date && (q.to === null || q.to >= jan1Date))!;
      c[p.status]++;
    }
    return c;
  };
  years.push({
    year: y,
    jan1,
    dec31,
    any,
    changes,
    counts: { jan1: count(jan1), dec31: count(dec31), any: count(any) },
  });
}

for (let i = 1; i < years.length; i++) {
  const prev = years[i - 1]!;
  const cur = years[i]!;
  const onJan1 = new Set(
    cur.changes.filter((c) => c.date === `${cur.year}-01-01`).map((c) => c.entity),
  );
  const a = prev.dec31
    .filter((x) => !onJan1.has(x))
    .sort()
    .join();
  const b = cur.jan1
    .filter((x) => !onJan1.has(x))
    .sort()
    .join();
  if (a !== b)
    errors.push(`${cur.year}: Dec 31 of ${prev.year} ≠ Jan 1 apart from 1 January changes`);
}

// ------------------------------------------------------------------ write

if (unmatchedNe.length)
  console.warn(`Natural Earth units neither included nor excluded:\n  ${unmatchedNe.join("\n  ")}`);
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}

const meta = {
  generated: "by research/world-census/build-entities.ts",
  range: RANGE,
  rule: "Sovereign periods are Gleditsch–Ward system dates (the basis of CShapes 2.0) unless curation.ts gives explicit periods, which say why in notes. Dependencies, occupied, administered and unrecognised entities are curated. Periods are clipped at 1980-01-01; existence.from null = existed before 1980.",
  excluded: EXCLUDED,
};
writeFileSync(join(HERE, "entities.json"), `${JSON.stringify({ meta, entities }, null, 1)}\n`);
writeFileSync(
  join(HERE, "years.json"),
  `${JSON.stringify({ meta: { range: RANGE }, years }, null, 1)}\n`,
);

const span = years.map((y) => y.any.length);
console.log(
  `entities: ${entities.length}; per year (any day) min ${Math.min(...span)} max ${Math.max(...span)}`,
);
for (const y of years)
  console.log(
    `${y.year} jan1 ${y.counts.jan1.total} (sov ${y.counts.jan1.sovereign}) dec31 ${y.counts.dec31.total} (sov ${y.counts.dec31.sovereign}) any ${y.counts.any.total} changes ${y.changes.filter((c) => c.kind !== "border").length}`,
  );
