// Recurrence expansion. Events carry a minimal `recur` rule (the slice
// of RFC 5545 that actually matters for v1 — WEEKLY/MONTHLY/YEARLY +
// interval + byday + bymonthday + until/count) plus `exdates` for
// skipped instances and `overrides` for per-instance edits.
//
// expandEvents(events, {start, end}) returns flat per-instance records
// sorted by start. Each instance has:
//   parentId       — event.id of the source
//   originalStart  — the un-modified start ms for this instance, used
//                    as the key for exdates + overrides
//   dtStart/dtEnd  — possibly overridden values
//   ...the rest of the parent fields, with override patch applied
//
// Key invariants:
//   1. Date setters (not ms math) — DST safe.
//   2. Cap of 500 instances per event per call — protects against an
//      unbounded rule with no until/count.
//   3. Yearly Feb-29 and monthly day-29/30/31 skip months without that
//      date (Outlook-2003 behavior). The skip is silent.
//
// Non-recurring events fall through unchanged — for them an instance is
// just `{ ...event, parentId: event.id, originalStart: event.dtStart }`.
//
// Events are the shared `CalEvent` shape (views/common.ts) — the same type
// store records and expanded instances both satisfy, per that module's own
// doc comment. `recur`/`overrides` are typed loosely (`unknown`) there since
// the underlying store is plain untyped JS, so this module narrows them
// locally to the RecurRule / override shapes it actually reads.

import { WEEKDAY_CODES } from "./util/date.ts";
import type { CalEvent } from "./views/common.ts";
import { propertyAt } from "../../sdk/std/record.ts";

const MAX_INSTANCES_PER_EVENT = 500;

interface RecurRule {
  freq: string;
  interval?: number;
  count?: number;
  until?: number;
  byday?: string[];
  bymonthday?: number;
}

type EventOverride = { dtStart?: number; dtEnd?: number } & Record<string, unknown>;

export function expandEvents(
  events: CalEvent[],
  { start, end }: { start: number; end: number },
): CalEvent[] {
  const out: CalEvent[] = [];
  for (const ev of events) {
    expandOne(ev, start, end, out);
  }
  out.sort((a, b) => a.dtStart - b.dtStart);
  return out;
}

function expandOne(ev: CalEvent, winStart: number, winEnd: number, out: CalEvent[]): void {
  if (!ev.recur) {
    // One-shot event. Include if it overlaps the window.
    if (ev.dtEnd <= winStart) return;
    if (ev.dtStart >= winEnd) return;
    out.push(materialize(ev, ev.dtStart));
    return;
  }
  const duration = Math.max(0, ev.dtEnd - ev.dtStart);
  const exSet = new Set(ev.exdates || []);
  const overrides = (ev.overrides || {}) as Record<string, EventOverride>;
  const rule = ev.recur as RecurRule;
  const interval = Math.max(1, rule.interval || 1);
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
    // Apply override if present. Overrides may move the instance in time,
    // change the title, etc. We compare against the *overridden* window
    // for visibility but keep originalStart as the rule-position key.
    const override = propertyAt(overrides, String(instStartMs)) || null;
    const dtStart = override?.dtStart ?? instStartMs;
    const dtEnd = override?.dtEnd ?? instEndMs;
    if (dtEnd <= winStart) continue;
    if (dtStart >= winEnd) continue;

    out.push(materialize(ev, instStartMs, dtStart, dtEnd, override));
  }
}

function materialize(
  parent: CalEvent,
  originalStart: number,
  dtStart?: number | null,
  dtEnd?: number | null,
  override?: EventOverride | null,
): CalEvent {
  // For one-shot events the optional args are undefined → pass through.
  const start = dtStart != null ? dtStart : parent.dtStart;
  const end = dtEnd != null ? dtEnd : parent.dtEnd;
  const merged = override ? { ...parent, ...override } : parent;
  return {
    ...merged,
    parentId: parent.id,
    originalStart,
    dtStart: start,
    dtEnd: end,
    isException: !!override,
  };
}

// Generator of instance start timestamps for a recurrence rule. Stops
// after MAX_INSTANCES_PER_EVENT iterations to avoid unbounded loops.
function* iterateRule(dtStart: number, rule: RecurRule, interval: number) {
  if (rule.freq === "WEEKLY") {
    yield* iterateWeekly(dtStart, rule, interval);
  } else if (rule.freq === "MONTHLY") {
    yield* iterateMonthly(dtStart, rule, interval);
  } else if (rule.freq === "YEARLY") {
    yield* iterateYearly(dtStart, interval);
  } else {
    // Unknown freq — emit only the seed so we don't drop the event entirely.
    yield dtStart;
  }
}

// WEEKLY: every `interval` weeks. If byday is set, emit on each listed
// weekday within each window-week; otherwise emit on dtStart's weekday.
function* iterateWeekly(dtStart: number, rule: RecurRule, interval: number) {
  const seed = new Date(dtStart);
  const defaultDay = WEEKDAY_CODES[seed.getDay()];
  if (defaultDay === undefined) throw new RangeError("Invalid weekday index");
  const dayCodes: string[] = rule.byday && rule.byday.length ? rule.byday : [defaultDay];
  const dayIdxs = dayCodes
    .map((code: string) => WEEKDAY_CODES.indexOf(code))
    .filter((i: number) => i >= 0)
    .sort((a: number, b: number) => a - b);
  if (!dayIdxs.length) {
    yield dtStart;
    return;
  }

  const hours = seed.getHours();
  const minutes = seed.getMinutes();
  const seconds = seed.getSeconds();

  // Anchor on the Sunday of dtStart's week.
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

// MONTHLY: every `interval` months on bymonthday (defaults to dtStart's
// day-of-month). For days 29/30/31, months that lack that date are
// skipped silently (Outlook 2003 behavior).
function* iterateMonthly(dtStart: number, rule: RecurRule, interval: number) {
  const seed = new Date(dtStart);
  const targetDay = rule.bymonthday || seed.getDate();
  const hours = seed.getHours();
  const minutes = seed.getMinutes();
  const seconds = seed.getSeconds();

  let monthOffset = 0;
  for (let n = 0; n < MAX_INSTANCES_PER_EVENT * 12; n++) {
    const cand = new Date(
      seed.getFullYear(),
      seed.getMonth() + monthOffset,
      1,
      hours,
      minutes,
      seconds,
      0,
    );
    monthOffset += interval;
    const daysInMonth = new Date(cand.getFullYear(), cand.getMonth() + 1, 0).getDate();
    if (targetDay > daysInMonth) continue; // skip months without this day
    cand.setDate(targetDay);
    if (cand.getTime() < dtStart) continue;
    yield cand.getTime();
  }
}

// YEARLY: every `interval` years on dtStart's month/day. Feb-29 yearly
// skips non-leap years (Outlook 2003 behavior — pick the policy, don't
// silently jitter to Feb-28).
function* iterateYearly(dtStart: number, interval: number) {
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
    if (targetDay > daysInMonth) continue; // Feb-29 in non-leap year, etc.
    cand.setDate(targetDay);
    if (cand.getTime() < dtStart) continue;
    yield cand.getTime();
  }
}
