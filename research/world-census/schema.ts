/**
 * The strict checker for findings/<id>.json. Hand-written so the research
 * tree needs no dependencies: every object is checked for unknown keys,
 * every enum against its list, every cross-reference resolved.
 */

import { AVAILABILITY, CHECKLIST, type Entity, type Findings } from "./types.ts";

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
    ["notes", "problems"],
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
  /** A search that actually ran: an agent's, with an answer (a blocked one did not). */
  const ran = (id: string | null): boolean => {
    const q = id ? searchIds.get(id) : undefined;
    return !!q && q.agent && q.result !== "blocked";
  };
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

  // Problems: searches that still could not run after a retry. They are kept
  // out of `searches` (a search that did not run settles nothing) and recorded
  // here with the host, the error and every attempt's timestamp.
  if (f.problems !== undefined) {
    for (const [i, raw] of c.arr(f.problems, "problems").entries()) {
      const p = `problems[${i}]`;
      const m = c.obj(raw, p, ["category", "host", "query", "error", "attempts"], ["language"]);
      if (!m) continue;
      c.oneOf(m.category, `${p}.category`, CHECKLIST);
      if (m.language !== undefined) c.str(m.language, `${p}.language`, { re: LANG });
      c.str(m.host, `${p}.host`);
      c.str(m.query, `${p}.query`);
      c.str(m.error, `${p}.error`);
      for (const [j, a] of c.arr(m.attempts, `${p}.attempts`, 1).entries())
        c.str(a, `${p}.attempts[${j}]`);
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
      if (status === "complete" && !srch.some((q) => ran(q)))
        c.fail(
          p,
          "a complete category needs at least one search made by a regional agent that actually ran (seeded searches and blocked ones do not count)",
        );
    }
    // Every source is reachable from its category.
    for (const [sid, cat] of sourceIds) {
      const r = cl[cat] as Obj | undefined;
      if (r && Array.isArray(r.sources) && !r.sources.includes(sid))
        c.fail(`checklist.${cat}`, `does not list source ${sid}`);
    }
  }

  if (status === "complete" && entity) {
    const searched = new Set(langs.filter((l): l is string => !!l));
    const used = new Set(
      [...searchIds.values()]
        .filter((q) => q.agent && q.result !== "blocked")
        .map((q) => q.language),
    );
    for (const l of new Set(["en", ...entity.langs])) {
      if (!searched.has(l)) c.fail("languagesSearched", `complete but ${l} not searched`);
      if (!used.has(l)) c.fail("searches", `complete but no agent search in ${l} that ran`);
    }
    if (searchIds.size === 0) c.fail("searches", "a complete file records its searches");
  }
  return c.errors;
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
