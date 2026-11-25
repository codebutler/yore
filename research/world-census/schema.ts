/**
 * The strict checker for findings/<id>.json. Hand-written so the research
 * tree needs no dependencies: every object is checked for unknown keys,
 * every enum against its list, every cross-reference resolved.
 */

import {
  AVAILABILITY,
  CHECKLIST,
  DIRECTORY_DECODE,
  DIRECTORY_LISTINGS,
  DIRECTORY_MEDIUM,
  type Entity,
  type Findings,
} from "./types.ts";

type Obj = Record<string, unknown>;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[a-z0-9][a-z0-9-]*$/;
const LANG = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;

class Checker {
  errors: string[] = [];
  constructor(private readonly file: string) {}

  fail(path: string, msg: string): void {
    this.errors.push(`${this.file}: ${path}: ${msg}`);
  }

  obj(v: unknown, path: string, required: string[], optional: string[] = []): Obj | null {
    if (typeof v !== "object" || v === null || Array.isArray(v)) {
      this.fail(path, "expected an object");
      return null;
    }
    const o = v as Obj;
    for (const k of required) if (!(k in o)) this.fail(path, `missing "${k}"`);
    for (const k of Object.keys(o))
      if (!required.includes(k) && !optional.includes(k)) this.fail(path, `unknown key "${k}"`);
    return o;
  }

  str(
    v: unknown,
    path: string,
    opts: { re?: RegExp; empty?: boolean; nullable?: boolean } = {},
  ): string | null {
    if (v === null && opts.nullable) return null;
    if (typeof v !== "string") {
      this.fail(path, opts.nullable ? "expected a string or null" : "expected a string");
      return null;
    }
    if (!opts.empty && v.trim() === "") this.fail(path, "empty string");
    if (opts.re && !opts.re.test(v)) this.fail(path, `"${v}" does not match ${opts.re}`);
    return v;
  }

  oneOf<T extends string>(v: unknown, path: string, list: readonly T[]): T | null {
    if (typeof v !== "string" || !(list as readonly string[]).includes(v)) {
      this.fail(path, `expected one of ${list.join(" | ")}, got ${JSON.stringify(v)}`);
      return null;
    }
    return v as T;
  }

  int(v: unknown, path: string, min: number, max: number): number | null {
    if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
      this.fail(path, `expected an integer ${min}–${max}`);
      return null;
    }
    return v;
  }

  bool(v: unknown, path: string): void {
    if (typeof v !== "boolean") this.fail(path, "expected true or false");
  }

  arr(v: unknown, path: string, min = 0): unknown[] {
    if (!Array.isArray(v)) {
      this.fail(path, "expected an array");
      return [];
    }
    if (v.length < min) this.fail(path, `expected at least ${min} item(s)`);
    return v;
  }

  url(v: unknown, path: string, nullable = false): string | null {
    const s = this.str(v, path, { nullable });
    if (s !== null && !/^https?:\/\/\S+$/.test(s)) this.fail(path, `not an http(s) URL: ${s}`);
    return s;
  }
}

const TRI = ["yes", "no", "unknown"] as const;
const DETAILS = ["street", "roads", "boundaries", "none", "unknown"] as const;

/** Returns every problem with one findings file; empty when it is valid. */
export function validateFindings(
  json: unknown,
  file: string,
  entities: Map<string, Entity>,
): string[] {
  const c = new Checker(file);
  const f = c.obj(
    json,
    "$",
    [
      "schema",
      "entity",
      "status",
      "researchedBy",
      "updated",
      "languagesSearched",
      "checklist",
      "sources",
      "searches",
      "manual",
    ],
    ["notes", "problems", "directories"],
  );
  if (!f) return c.errors;
  if (f.schema !== 1) c.fail("schema", "expected 1");
  const entityId = c.str(f.entity, "entity");
  const entity = entityId ? entities.get(entityId) : undefined;
  if (entityId && !entity) c.fail("entity", `unknown entity id ${entityId}`);
  if (entityId && !file.endsWith(`${entityId}.json`))
    c.fail("entity", `file name must be ${entityId}.json`);
  const status = c.oneOf(f.status, "status", [
    "not-started",
    "seeded",
    "in-progress",
    "complete",
  ] as const);
  for (const [i, r] of c.arr(f.researchedBy, "researchedBy").entries())
    c.str(r, `researchedBy[${i}]`);
  c.str(f.updated, "updated", { re: DATE });
  const langs = c
    .arr(f.languagesSearched, "languagesSearched")
    .map((l, i) => c.str(l, `languagesSearched[${i}]`, { re: LANG }));
  if (f.notes !== undefined) c.str(f.notes, "notes", { empty: true });

  // Sources
  const sourceIds = new Map<string, string>();
  for (const [i, raw] of c.arr(f.sources, "sources").entries()) {
    const p = `sources[${i}]`;
    const s = c.obj(
      raw,
      p,
      [
        "id",
        "name",
        "publisher",
        "type",
        "category",
        "years",
        "detail",
        "extent",
        "routing",
        "names",
        "addressRanges",
        "format",
        "datum",
        "availability",
        "licence",
        "evidence",
        "languages",
        "verified",
        "origin",
      ],
      ["globalId", "extentNote", "caveats"],
    );
    if (!s) continue;
    const id = c.str(s.id, `${p}.id`, { re: ID });
    const category = c.oneOf(s.category, `${p}.category`, CHECKLIST);
    if (id) {
      if (sourceIds.has(id)) c.fail(`${p}.id`, `duplicate source id ${id}`);
      sourceIds.set(id, category ?? "");
    }
    c.str(s.name, `${p}.name`);
    c.str(s.publisher, `${p}.publisher`);
    c.oneOf(s.type, `${p}.type`, ["open", "commercial", "historical"] as const);
    if (s.globalId !== undefined) c.str(s.globalId, `${p}.globalId`, { re: ID });
    for (const [j, y] of c.arr(s.years, `${p}.years`, 1).entries()) {
      const yo = c.obj(y, `${p}.years[${j}]`, ["from", "to", "basis"]);
      if (!yo) continue;
      const from = c.int(yo.from, `${p}.years[${j}].from`, 1800, 2030);
      const to = c.int(yo.to, `${p}.years[${j}].to`, 1800, 2030);
      if (from !== null && to !== null && from > to) c.fail(`${p}.years[${j}]`, "from > to");
      c.oneOf(yo.basis, `${p}.years[${j}].basis`, [
        "content",
        "release",
        "retro-filter",
        "unknown",
      ] as const);
    }
    c.oneOf(s.detail, `${p}.detail`, DETAILS);
    const extent = c.oneOf(s.extent, `${p}.extent`, ["national", "partial"] as const);
    if (s.extentNote !== undefined) c.str(s.extentNote, `${p}.extentNote`);
    if (extent === "partial" && s.extentNote === undefined)
      c.fail(`${p}.extentNote`, "a partial source must say what it covers");
    c.oneOf(s.routing, `${p}.routing`, TRI);
    c.oneOf(s.names, `${p}.names`, TRI);
    c.oneOf(s.addressRanges, `${p}.addressRanges`, TRI);
    c.str(s.format, `${p}.format`);
    c.str(s.datum, `${p}.datum`, { nullable: true });
    const av = c.obj(s.availability, `${p}.availability`, ["state", "url", "checked", "method"]);
    if (av) {
      const state = c.oneOf(av.state, `${p}.availability.state`, AVAILABILITY);
      const url = c.url(av.url, `${p}.availability.url`, true);
      const checked = c.str(av.checked, `${p}.availability.checked`, { re: DATE, nullable: true });
      c.str(av.method, `${p}.availability.method`);
      if (
        (state === "downloadable" || state === "manual" || state === "account") &&
        (url === null || checked === null)
      ) {
        c.fail(`${p}.availability`, `${state} needs url and checked`);
      }
      if (state === "local" && checked === null)
        c.fail(`${p}.availability`, "local needs checked (the day the file was read from disk)");
    }
    c.str(s.licence, `${p}.licence`, { nullable: true });
    for (const [j, e] of c.arr(s.evidence, `${p}.evidence`, 1).entries()) {
      const eo = c.obj(e, `${p}.evidence[${j}]`, ["url", "note"]);
      if (eo) {
        c.url(eo.url, `${p}.evidence[${j}].url`);
        c.str(eo.note, `${p}.evidence[${j}].note`);
      }
    }
    for (const [j, l] of c.arr(s.languages, `${p}.languages`, 1).entries())
      c.str(l, `${p}.languages[${j}]`, { re: LANG });
    c.bool(s.verified, `${p}.verified`);
    if (s.caveats !== undefined) c.str(s.caveats, `${p}.caveats`);
    const origin = c.obj(s.origin, `${p}.origin`, ["kind"], ["ref", "region", "date"]);
    if (origin) {
      const kind = c.oneOf(origin.kind, `${p}.origin.kind`, ["seed", "agent"] as const);
      if (kind === "seed") c.str(origin.ref, `${p}.origin.ref`);
      if (kind === "agent") {
        c.str(origin.region, `${p}.origin.region`);
        c.str(origin.date, `${p}.origin.date`, { re: DATE });
      }
    }
  }

  // Searches
  const searchIds = new Map<
    string,
    { category: string; result: string; agent: boolean; language: string }
  >();
  for (const [i, raw] of c.arr(f.searches, "searches").entries()) {
    const p = `searches[${i}]`;
    const s = c.obj(
      raw,
      p,
      ["id", "date", "where", "query", "language", "category", "result", "origin"],
      ["sources", "note"],
    );
    if (!s) continue;
    const id = c.str(s.id, `${p}.id`, { re: ID });
    c.str(s.date, `${p}.date`, { re: DATE });
    c.str(s.where, `${p}.where`);
    c.str(s.query, `${p}.query`);
    const language = c.str(s.language, `${p}.language`, { re: LANG });
    const category = c.oneOf(s.category, `${p}.category`, CHECKLIST);
    const so = c.obj(s.origin, `${p}.origin`, ["kind"], ["ref", "region"]);
    const sk = so ? c.oneOf(so.kind, `${p}.origin.kind`, ["seed", "agent"] as const) : null;
    if (so && sk === "seed") c.str(so.ref, `${p}.origin.ref`);
    if (so && sk === "agent") c.str(so.region, `${p}.origin.region`);
    const result = c.oneOf(s.result, `${p}.result`, ["hit", "none", "blocked"] as const);
    if (s.sources !== undefined) {
      for (const [j, r] of c.arr(s.sources, `${p}.sources`).entries()) {
        const rid = c.str(r, `${p}.sources[${j}]`);
        if (rid && !sourceIds.has(rid)) c.fail(`${p}.sources[${j}]`, `unknown source ${rid}`);
      }
    }
    if (result === "hit" && (!Array.isArray(s.sources) || s.sources.length === 0))
      c.fail(p, "a hit must name the source(s) it found");
    if (s.note !== undefined) c.str(s.note, `${p}.note`);
    if (id) {
      if (searchIds.has(id)) c.fail(`${p}.id`, `duplicate search id ${id}`);
      searchIds.set(id, {
        category: category ?? "",
        result: result ?? "",
        agent: sk === "agent",
        language: language ?? "",
      });
    }
  }

  // Manual-download list
  for (const [i, raw] of c.arr(f.manual, "manual").entries()) {
    const p = `manual[${i}]`;
    const m = c.obj(raw, p, ["source", "url", "reason", "note"]);
    if (!m) continue;
    const sid = c.str(m.source, `${p}.source`);
    if (sid && !sourceIds.has(sid)) c.fail(`${p}.source`, `unknown source ${sid}`);
    c.url(m.url, `${p}.url`);
    c.oneOf(m.reason, `${p}.reason`, [
      "robots",
      "bot-challenge",
      "account",
      "size",
      "other",
    ] as const);
    c.str(m.note, `${p}.note`);
  }

  // Problems (searches that were retried and still fail)
  if (f.problems !== undefined) {
    for (const [i, raw] of c.arr(f.problems, "problems").entries()) {
      const p = `problems[${i}]`;
      const m = c.obj(raw, p, ["category", "host", "query", "error", "attempts"], ["language"]);
      if (!m) continue;
      c.oneOf(m.category, `${p}.category`, [...CHECKLIST, "directories"] as const);
      if (m.language !== undefined) c.str(m.language, `${p}.language`, { re: LANG });
      c.str(m.host, `${p}.host`);
      c.str(m.query, `${p}.query`);
      c.str(m.error, `${p}.error`);
      const at = c.arr(m.attempts, `${p}.attempts`);
      if (at.length === 0) c.fail(p, "a problem lists at least one attempt");
      for (const [j, a] of at.entries()) c.str(a, `${p}.attempts[${j}]`);
    }
  }

  // Checklist
  const cl = c.obj(f.checklist, "checklist", [...CHECKLIST]);
  if (cl) {
    for (const key of CHECKLIST) {
      const p = `checklist.${key}`;
      const r = c.obj(cl[key], p, ["state", "sources", "searches"], ["note"]);
      if (!r) continue;
      const state = c.oneOf(r.state, `${p}.state`, [
        "found",
        "none-found",
        "not-searched",
      ] as const);
      const srcs = c.arr(r.sources, `${p}.sources`).map((x, j) => c.str(x, `${p}.sources[${j}]`));
      const srch = c
        .arr(r.searches, `${p}.searches`)
        .map((x, j) => c.str(x, `${p}.searches[${j}]`));
      if (r.note !== undefined) c.str(r.note, `${p}.note`);
      for (const sid of srcs) {
        if (sid && !sourceIds.has(sid)) c.fail(p, `unknown source ${sid}`);
        else if (sid && sourceIds.get(sid) !== key)
          c.fail(p, `source ${sid} is filed under category ${sourceIds.get(sid)}`);
      }
      for (const qid of srch) if (qid && !searchIds.has(qid)) c.fail(p, `unknown search ${qid}`);
      if (state === "found" && srcs.length === 0) c.fail(p, "found needs at least one source");
      if (state === "none-found") {
        if (srcs.length) c.fail(p, "none-found must not list sources");
        if (!srch.some((q) => q && searchIds.get(q)?.result !== "hit"))
          c.fail(p, "none-found needs at least one recorded search without a hit");
      }
      if (status === "complete" && state === "not-searched")
        c.fail(p, "a complete file has no unsearched category");
      if (
        status === "complete" &&
        !srch.some((q) => q && searchIds.get(q)?.agent && searchIds.get(q)?.result !== "blocked")
      )
        c.fail(
          p,
          "a complete category needs at least one search made by a regional agent that actually ran (seeded and blocked searches do not count)",
        );
    }
    // Every source is reachable from its category.
    for (const [sid, cat] of sourceIds) {
      const r = cl[cat] as Obj | undefined;
      if (r && Array.isArray(r.sources) && !r.sources.includes(sid))
        c.fail(`checklist.${cat}`, `does not list source ${sid}`);
    }
  }

  if (f.directories !== undefined)
    checkDirectories(c, f.directories, new Set(sourceIds.keys()), entities, entityId);

  if (status === "complete" && entity) {
    const searched = new Set(langs.filter((l): l is string => !!l));
    const used = new Set(
      [...searchIds.values()]
        .filter((q) => q.agent && q.result !== "blocked")
        .map((q) => q.language),
    );
    for (const l of new Set(["en", ...entity.langs])) {
      if (!searched.has(l)) c.fail("languagesSearched", `complete but ${l} not searched`);
      if (!used.has(l)) c.fail("searches", `complete but no agent search that ran in ${l}`);
    }
    if (searchIds.size === 0) c.fail("searches", "a complete file records its searches");
  }
  return c.errors;
}

const AVAIL_CHECK = (c: Checker, raw: unknown, p: string): void => {
  const av = c.obj(raw, p, ["state", "url", "checked", "method"]);
  if (!av) return;
  const state = c.oneOf(av.state, `${p}.state`, AVAILABILITY);
  const url = c.url(av.url, `${p}.url`, true);
  const checked = c.str(av.checked, `${p}.checked`, { re: DATE, nullable: true });
  c.str(av.method, `${p}.method`);
  if (
    (state === "downloadable" || state === "manual" || state === "account") &&
    (url === null || checked === null)
  )
    c.fail(p, `${state} needs url and checked`);
};

const ORIGIN_CHECK = (c: Checker, raw: unknown, p: string, dated: boolean): "seed" | "agent" | null => {
  const o = c.obj(raw, p, ["kind"], ["ref", "region", "date"]);
  if (!o) return null;
  const kind = c.oneOf(o.kind, `${p}.kind`, ["seed", "agent"] as const);
  if (kind === "seed") c.str(o.ref, `${p}.ref`);
  if (kind === "agent") {
    c.str(o.region, `${p}.region`);
    if (dated) c.str(o.date, `${p}.date`, { re: DATE });
  }
  return kind;
};

const COUNT = (c: Checker, v: unknown, p: string): void => {
  if (v === null) return;
  c.int(v, p, 0, 2_000_000_000);
};

/**
 * The phone/business-directory dimension. Its own state: `found` needs a
 * product, `none-found` an agent search that ran and found nothing (or a
 * `coveredBy` entity), and every search, manual item and product reference
 * must resolve.
 */
function checkDirectories(
  c: Checker,
  raw: unknown,
  mapSourceIds: Set<string>,
  entities: Map<string, Entity>,
  self: string | null,
): void {
  const d = c.obj(
    raw,
    "directories",
    ["state", "products", "searches", "manual", "researchedBy", "updated"],
    ["coveredBy", "note"],
  );
  if (!d) return;
  const state = c.oneOf(d.state, "directories.state", [
    "found",
    "none-found",
    "not-searched",
  ] as const);
  for (const [i, r] of c.arr(d.researchedBy, "directories.researchedBy").entries())
    c.str(r, `directories.researchedBy[${i}]`);
  c.str(d.updated, "directories.updated", { re: DATE });
  if (d.note !== undefined) c.str(d.note, "directories.note");
  const covered = d.coveredBy === undefined ? [] : c.arr(d.coveredBy, "directories.coveredBy");
  for (const [i, e] of covered.entries()) {
    const id = c.str(e, `directories.coveredBy[${i}]`);
    if (id && !entities.has(id)) c.fail(`directories.coveredBy[${i}]`, `unknown entity ${id}`);
    if (id && id === self) c.fail(`directories.coveredBy[${i}]`, "an entity cannot cover itself");
  }

  const ids = new Set<string>();
  for (const [i, rawP] of c.arr(d.products, "directories.products").entries()) {
    const p = `directories.products[${i}]`;
    const s = c.obj(
      rawP,
      p,
      [
        "id",
        "name",
        "publisher",
        "medium",
        "listings",
        "edition",
        "years",
        "extent",
        "records",
        "fields",
        "format",
        "decode",
        "availability",
        "licence",
        "evidence",
        "languages",
        "verified",
        "origin",
      ],
      [
        "globalId",
        "vintage",
        "extentNote",
        "decodeNote",
        "atlasYears",
        "geocoding",
        "sameAs",
        "caveats",
      ],
    );
    if (!s) continue;
    const id = c.str(s.id, `${p}.id`, { re: ID });
    if (id) {
      if (ids.has(id)) c.fail(`${p}.id`, `duplicate product id ${id}`);
      if (mapSourceIds.has(id)) c.fail(`${p}.id`, `${id} is also a map source id in this file`);
      ids.add(id);
    }
    c.str(s.name, `${p}.name`);
    c.str(s.publisher, `${p}.publisher`);
    if (s.globalId !== undefined) c.str(s.globalId, `${p}.globalId`, { re: ID });
    c.oneOf(s.medium, `${p}.medium`, DIRECTORY_MEDIUM);
    c.oneOf(s.listings, `${p}.listings`, DIRECTORY_LISTINGS);
    if (s.edition !== null) c.int(s.edition, `${p}.edition`, 1970, 2030);
    for (const [j, y] of c.arr(s.years, `${p}.years`, 1).entries()) {
      const yo = c.obj(y, `${p}.years[${j}]`, ["from", "to", "basis"]);
      if (!yo) continue;
      const from = c.int(yo.from, `${p}.years[${j}].from`, 1900, 2030);
      const to = c.int(yo.to, `${p}.years[${j}].to`, 1900, 2030);
      if (from !== null && to !== null && from > to) c.fail(`${p}.years[${j}]`, "from > to");
      c.oneOf(yo.basis, `${p}.years[${j}].basis`, [
        "content",
        "release",
        "retro-filter",
        "unknown",
      ] as const);
    }
    if (s.vintage !== undefined) c.str(s.vintage, `${p}.vintage`);
    const extent = c.oneOf(s.extent, `${p}.extent`, ["national", "partial"] as const);
    if (s.extentNote !== undefined) c.str(s.extentNote, `${p}.extentNote`);
    if (extent === "partial" && s.extentNote === undefined)
      c.fail(`${p}.extentNote`, "a partial product must say what it covers");
    const rec = c.obj(
      s.records,
      `${p}.records`,
      ["total", "business", "residential", "basis"],
      ["note"],
    );
    if (rec) {
      COUNT(c, rec.total, `${p}.records.total`);
      COUNT(c, rec.business, `${p}.records.business`);
      COUNT(c, rec.residential, `${p}.records.residential`);
      c.oneOf(rec.basis, `${p}.records.basis`, [
        "measured",
        "stated",
        "estimated",
        "unknown",
      ] as const);
      if (rec.note !== undefined) c.str(rec.note, `${p}.records.note`);
    }
    const fl = c.obj(
      s.fields,
      `${p}.fields`,
      ["classification", "geocodes", "finePostcode", "houseNumbers", "fax"],
      ["classificationNote"],
    );
    if (fl) {
      for (const k of ["classification", "geocodes", "finePostcode", "houseNumbers", "fax"])
        c.oneOf(fl[k], `${p}.fields.${k}`, TRI);
      if (fl.classificationNote !== undefined)
        c.str(fl.classificationNote, `${p}.fields.classificationNote`);
    }
    c.str(s.format, `${p}.format`);
    c.oneOf(s.decode, `${p}.decode`, DIRECTORY_DECODE);
    if (s.decodeNote !== undefined) c.str(s.decodeNote, `${p}.decodeNote`);
    if (s.atlasYears !== undefined)
      for (const [j, y] of c.arr(s.atlasYears, `${p}.atlasYears`, 1).entries())
        c.int(y, `${p}.atlasYears[${j}]`, 1980, 2030);
    if (s.geocoding !== undefined)
      for (const [j, g] of c.arr(s.geocoding, `${p}.geocoding`, 1).entries()) {
        const go = c.obj(g, `${p}.geocoding[${j}]`, [
          "scope",
          "listings",
          "interpolated",
          "street",
          "finePostcode",
          "postcode",
          "unmatched",
        ]);
        if (!go) continue;
        c.str(go.scope, `${p}.geocoding[${j}].scope`);
        for (const k of ["listings", "interpolated", "street", "finePostcode", "postcode", "unmatched"])
          c.int(go[k], `${p}.geocoding[${j}].${k}`, 0, 2_000_000_000);
        const parts = ["interpolated", "street", "finePostcode", "postcode", "unmatched"].reduce(
          (a, k) => a + (typeof go[k] === "number" ? (go[k] as number) : 0),
          0,
        );
        if (typeof go.listings === "number" && parts !== go.listings)
          c.fail(`${p}.geocoding[${j}]`, `parts sum to ${parts}, listings is ${go.listings}`);
      }
    AVAIL_CHECK(c, s.availability, `${p}.availability`);
    c.str(s.licence, `${p}.licence`, { nullable: true });
    for (const [j, e] of c.arr(s.evidence, `${p}.evidence`, 1).entries()) {
      const eo = c.obj(e, `${p}.evidence[${j}]`, ["url", "note"]);
      if (eo) {
        c.url(eo.url, `${p}.evidence[${j}].url`);
        c.str(eo.note, `${p}.evidence[${j}].note`);
      }
    }
    for (const [j, l] of c.arr(s.languages, `${p}.languages`, 1).entries())
      c.str(l, `${p}.languages[${j}]`, { re: LANG });
    c.bool(s.verified, `${p}.verified`);
    if (s.sameAs !== undefined) {
      const sa = c.str(s.sameAs, `${p}.sameAs`);
      if (sa && !mapSourceIds.has(sa)) c.fail(`${p}.sameAs`, `no map source ${sa} in this file`);
    }
    if (s.caveats !== undefined) c.str(s.caveats, `${p}.caveats`);
    ORIGIN_CHECK(c, s.origin, `${p}.origin`, true);
  }

  const searches = new Map<string, { result: string; agent: boolean }>();
  for (const [i, rawS] of c.arr(d.searches, "directories.searches").entries()) {
    const p = `directories.searches[${i}]`;
    const s = c.obj(
      rawS,
      p,
      ["id", "date", "where", "query", "language", "result", "origin"],
      ["sources", "note"],
    );
    if (!s) continue;
    const id = c.str(s.id, `${p}.id`, { re: ID });
    c.str(s.date, `${p}.date`, { re: DATE });
    c.str(s.where, `${p}.where`);
    c.str(s.query, `${p}.query`);
    c.str(s.language, `${p}.language`, { re: LANG });
    const result = c.oneOf(s.result, `${p}.result`, ["hit", "none", "blocked"] as const);
    const kind = ORIGIN_CHECK(c, s.origin, `${p}.origin`, false);
    if (s.sources !== undefined)
      for (const [j, r] of c.arr(s.sources, `${p}.sources`).entries()) {
        const rid = c.str(r, `${p}.sources[${j}]`);
        if (rid && !ids.has(rid)) c.fail(`${p}.sources[${j}]`, `unknown product ${rid}`);
      }
    if (result === "hit" && (!Array.isArray(s.sources) || s.sources.length === 0))
      c.fail(p, "a hit must name the product(s) it found");
    if (s.note !== undefined) c.str(s.note, `${p}.note`);
    if (id) {
      if (searches.has(id)) c.fail(`${p}.id`, `duplicate search id ${id}`);
      searches.set(id, { result: result ?? "", agent: kind === "agent" });
    }
  }

  for (const [i, rawM] of c.arr(d.manual, "directories.manual").entries()) {
    const p = `directories.manual[${i}]`;
    const m = c.obj(rawM, p, ["source", "url", "reason", "note"]);
    if (!m) continue;
    const sid = c.str(m.source, `${p}.source`);
    if (sid && !ids.has(sid)) c.fail(`${p}.source`, `unknown product ${sid}`);
    c.url(m.url, `${p}.url`);
    c.oneOf(m.reason, `${p}.reason`, ["robots", "bot-challenge", "account", "size", "other"] as const);
    c.str(m.note, `${p}.note`);
  }

  const ran = [...searches.values()].some((q) => q.agent && q.result !== "blocked");
  if (state === "found" && ids.size === 0) c.fail("directories", "found needs at least one product");
  if (state === "none-found") {
    if (ids.size) c.fail("directories", "none-found must not list products");
    if (!ran && covered.length === 0)
      c.fail(
        "directories",
        "none-found needs an agent search that ran (or a coveredBy entity whose directory covers this one)",
      );
  }
  if (state === "found" && !ran && ![...searches.values()].length)
    c.fail("directories", "found needs at least one recorded search");
}

/** An empty findings file for an entity: every category not searched yet. */
export function emptyFindings(entity: Entity, date: string): Findings {
  const checklist = Object.fromEntries(
    CHECKLIST.map((k) => [k, { state: "not-searched", sources: [], searches: [] }]),
  ) as unknown as Findings["checklist"];
  return {
    schema: 1,
    entity: entity.id,
    status: "not-started",
    researchedBy: [],
    updated: date,
    languagesSearched: [],
    checklist,
    sources: [],
    searches: [],
    manual: [],
  };
}
