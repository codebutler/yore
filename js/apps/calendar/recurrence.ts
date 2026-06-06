// Recurrence expansion (ported from v1 apps/calendar/recurrence.js). Pure logic
// — no DOM / storage / capability imports — so it unit-tests headless. Events
// carry a minimal `recur` rule (the slice of RFC 5545 v1 implements:
// WEEKLY/MONTHLY/YEARLY + interval + byday + bymonthday + until/count), plus
// `exdates` for skipped instances and `overrides` for per-instance edits.
//
// expandEvents(events, { start, end }) returns flat per-instance records sorted
// by start. Each instance carries parentId, originalStart (the un-modified start
// ms — the key for exdates + overrides), possibly-overridden dtStart/dtEnd, and
// the rest of the parent fields with any override patch applied.
//
// Invariants preserved from v1:
//   1. Date setters (not ms math) drive iteration → DST-safe.
//   2. Cap of 500 instances per event per call guards an unbounded rule.
//   3. Yearly Feb-29 and monthly day-29/30/31 silently skip months/years that
//      lack that date (Outlook-2003 behavior) — never jitter to the 28th/last.
import { WEEKDAY_CODES } from "./date-util.ts";

const MAX_INSTANCES_PER_EVENT = 500;

/** The recurrence vocabulary v1 implements (a minimal RFC-5545 subset). */
export interface RecurRule {
  freq: "WEEKLY" | "MONTHLY" | "YEARLY";
  /** Repeat every N units of `freq` (default 1). */
  interval?: number;
  /** WEEKLY: weekday codes to emit on (WEEKDAY_CODES); defaults to the seed weekday. */
  byday?: string[];
  /** MONTHLY: day-of-month to emit on; defaults to the seed day. */
  bymonthday?: number;
  /** Inclusive cutoff (ms) — no instance starts after it. */
  until?: number;
  /** Maximum number of instances emitted. */
  count?: number;
}

/** A per-instance edit, keyed in `overrides` by String(originalStart ms). */
export interface EventOverride {
  dtStart?: number;
  dtEnd?: number;
  [key: string]: unknown;
}

/** A calendar event record. Known timing/recurrence fields plus any carried-through display fields (title, category, …). */
export interface CalendarEvent {
  id: string;
  dtStart: number;
  dtEnd: number;
  recur?: RecurRule | null;
  exdates?: number[];
  overrides?: Record<string, EventOverride>;
  [key: string]: unknown;
}

/** One materialized occurrence of an event within the query window. */
export interface EventInstance extends CalendarEvent {
  parentId: string;
  originalStart: number;
  isException: boolean;
}

/** Window to expand into — half-open [start, end) in ms. */
export interface ExpandWindow {
  start: number;
  end: number;
}

/** Expand every event into its occurrences within the range, sorted by start. */
export function expandEvents(events: CalendarEvent[], range: ExpandWindow): EventInstance[] {
  const out: EventInstance[] = [];
  for (const ev of events) expandOne(ev, range.start, range.end, out);
  out.sort((a, b) => a.dtStart - b.dtStart);
  return out;
}

function expandOne(ev: CalendarEvent, winStart: number, winEnd: number, out: EventInstance[]): void {
  if (!ev.recur) {
    // One-shot event — include only if it overlaps the window.
    if (ev.dtEnd <= winStart) return;
    if (ev.dtStart >= winEnd) return;
    out.push(materialize(ev, ev.dtStart));
    return;
  }
  const duration = Math.max(0, ev.dtEnd - ev.dtStart);
  const exSet = new Set(ev.exdates ?? []);
  const overrides = ev.overrides ?? {};
  const rule = ev.recur;
  const interval = Math.max(1, rule.interval ?? 1);
  const countLimit = rule.count != null ? rule.count : Infinity;
  const untilMs = rule.until != null ? rule.until : Infinity;

  let produced = 0;
  let emitted = 0;
  for (const instStartMs of iterateRule(ev.dtStart, rule, interval)) {
    produced++;
    if (produced > MAX_INSTANCES_PER_EVENT) break;
    if (instStartMs > untilMs) break;
    if (emitted >= countLimit) break;
    emitted++;

    if (exSet.has(instStartMs)) continue;

    const instEndMs = instStartMs + duration;
    // An override may move the instance in time / retitle it. Visibility is
    // tested against the OVERRIDDEN window, but originalStart stays the
    // rule-position key (for exdates + overrides lookup).
    const override = overrides[String(instStartMs)] ?? null;
    const dtStart = override?.dtStart ?? instStartMs;
    const dtEnd = override?.dtEnd ?? instEndMs;
    if (dtEnd <= winStart) continue;
    if (dtStart >= winEnd) continue;

    out.push(materialize(ev, instStartMs, dtStart, dtEnd, override));
  }
}

function materialize(
  parent: CalendarEvent,
  originalStart: number,
  dtStart?: number,
  dtEnd?: number,
  override?: EventOverride | null,
): EventInstance {
  // One-shot events pass the optional args as undefined → fall back to parent.
  const start = dtStart != null ? dtStart : parent.dtStart;
  const end = dtEnd != null ? dtEnd : parent.dtEnd;
  const merged: CalendarEvent = override ? { ...parent, ...override } : parent;
  return {
    ...merged,
    parentId: parent.id,
    originalStart,
    dtStart: start,
    dtEnd: end,
    isException: !!override,
  };
}

// Instance start timestamps for a rule. Each iterator caps its own loop so an
// open-ended rule (no until/count) can't spin forever.
function* iterateRule(dtStart: number, rule: RecurRule, interval: number): Generator<number, void, unknown> {
  if (rule.freq === "WEEKLY") yield* iterateWeekly(dtStart, rule, interval);
  else if (rule.freq === "MONTHLY") yield* iterateMonthly(dtStart, rule, interval);
  else if (rule.freq === "YEARLY") yield* iterateYearly(dtStart, rule, interval);
  // Unknown freq from malformed persisted data — emit only the seed so the
  // event is not silently dropped.
  else yield dtStart;
}

// WEEKLY: every `interval` weeks. With byday, emit on each listed weekday within
// each window-week; otherwise on the seed's weekday.
function* iterateWeekly(dtStart: number, rule: RecurRule, interval: number): Generator<number, void, unknown> {
  const seed = new Date(dtStart);
  const dayCodes = rule.byday && rule.byday.length ? rule.byday : [WEEKDAY_CODES[seed.getDay()]];
  const dayIdxs = dayCodes
    .map((code) => WEEKDAY_CODES.indexOf(code))
    .filter((i) => i >= 0)
    .sort((a, b) => a - b);
  if (!dayIdxs.length) {
    yield dtStart;
    return;
  }

  const hours = seed.getHours();
  const minutes = seed.getMinutes();
  const seconds = seed.getSeconds();

  // Anchor on the Sunday of the seed's week.
  const anchor = new Date(seed);
  anchor.setHours(0, 0, 0, 0);
  anchor.setDate(anchor.getDate() - anchor.getDay());

  for (let weeks = 0; weeks < MAX_INSTANCES_PER_EVENT * 7; weeks += interval) {
    const weekStart = new Date(anchor);
    weekStart.setDate(weekStart.getDate() + weeks * 7);
    for (const dayIdx of dayIdxs) {
      const inst = new Date(weekStart);
      inst.setDate(inst.getDate() + dayIdx);
      inst.setHours(hours, minutes, seconds, 0);
      if (inst.getTime() < dtStart) continue;
      yield inst.getTime();
    }
  }
}

// MONTHLY: every `interval` months on bymonthday (defaults to the seed day).
// Days 29/30/31 silently skip months that lack them (Outlook-2003 behavior).
function* iterateMonthly(dtStart: number, rule: RecurRule, interval: number): Generator<number, void, unknown> {
  const seed = new Date(dtStart);
  const targetDay = rule.bymonthday ?? seed.getDate();
  const hours = seed.getHours();
  const minutes = seed.getMinutes();
  const seconds = seed.getSeconds();

  let monthOffset = 0;
  for (let n = 0; n < MAX_INSTANCES_PER_EVENT * 12; n++) {
    const cand = new Date(seed.getFullYear(), seed.getMonth() + monthOffset, 1, hours, minutes, seconds, 0);
    monthOffset += interval;
    const daysInMonth = new Date(cand.getFullYear(), cand.getMonth() + 1, 0).getDate();
    if (targetDay > daysInMonth) continue; // month lacks this day → skip
    cand.setDate(targetDay);
    if (cand.getTime() < dtStart) continue;
    yield cand.getTime();
  }
}

// YEARLY: every `interval` years on the seed's month/day. Feb-29 skips non-leap
// years (Outlook-2003 behavior — never jitter to Feb-28).
function* iterateYearly(dtStart: number, rule: RecurRule, interval: number): Generator<number, void, unknown> {
  const seed = new Date(dtStart);
  const targetMonth = seed.getMonth();
  const targetDay = seed.getDate();
  const hours = seed.getHours();
  const minutes = seed.getMinutes();
  const seconds = seed.getSeconds();

  let yearOffset = 0;
  for (let n = 0; n < MAX_INSTANCES_PER_EVENT; n++) {
    const year = seed.getFullYear() + yearOffset;
    yearOffset += interval;
    const cand = new Date(year, targetMonth, 1, hours, minutes, seconds, 0);
    const daysInMonth = new Date(year, targetMonth + 1, 0).getDate();
    if (targetDay > daysInMonth) continue; // Feb-29 in a non-leap year, etc.
    cand.setDate(targetDay);
    if (cand.getTime() < dtStart) continue;
    yield cand.getTime();
  }
}
