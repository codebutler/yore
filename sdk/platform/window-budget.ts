// Window budget — main-thread time charged to the window that caused it (#1969).
//
//   localStorage["yore.windows.budgetDebug"] = "1"   // then reload
//   yoreWindowBudget.dump()                          // one row per window, costliest first
//   yoreWindowBudget.reset()                         // start a fresh sample
//   yoreWindowBudget.record(false)                   // A/B: stop recording (true resumes)
//
// Why it exists: every window's layout, text shaping, painting and event
// handlers share the page's one main thread, and the frame-clock watch
// (`browser-frame-clock-debug.ts`) can say THAT the thread was busy but not
// for whom. #1961 spent over a minute inside one window's paragraph layout and
// froze every window; nothing could say which one. This ledger charges each
// slice of renderer and dispatch work to the window frame it was spent on,
// keyed by the frame's id (`Window.frameId()`, the identity the renderer's
// frame registry uses), and keeps a rolling budget per window that a
// window-system policy (#1970, Not Responding) reads.
//
// Time is SELF time. Slices nest — a pointer sample flushes layout, raises an
// event, the handler reads a rect, which flushes again — and each instant is
// charged once, to the innermost open slice. A slice opened for window B
// inside window A's handler charges B, not A.
//
// Accounting is off unless someone reads it: the debug flag, or a subscriber.
// Off, `begin` is one boolean read and `end(0)` returns at once; no clock is
// read.

import type { WidgetId } from "./renderer/types.ts";
import { storageHost } from "./storage-host.ts";

/** What the time was spent on. `text` is only recorded in detail mode (the
 *  debug flag); otherwise text measurement stays inside `layout`. */
export type WindowBudgetKind = "layout" | "text" | "paint" | "input" | "key" | "event" | "update";

export const WINDOW_BUDGET_KINDS: readonly WindowBudgetKind[] = Object.freeze([
  "layout",
  "text",
  "paint",
  "input",
  "key",
  "event",
  "update",
]);

export interface WindowBudgetOptions {
  /** Monotonic milliseconds. */
  readonly now: () => number;
  /** Closed frames kept per window. */
  readonly frames?: number;
  /** A frame in which a window was charged more than this is over budget.
   *  The default is the platform's long-task threshold. */
  readonly budgetMs?: number;
}

/** One window's rolling budget, as of the last closed frame. */
export interface WindowBudgetReading {
  readonly frameId: WidgetId;
  /** Charged ms in each kept frame, oldest first; the last is the newest. */
  readonly recentMs: readonly number[];
  /** Charged ms in the newest closed frame. */
  readonly lastFrameMs: number;
  /** Sum and worst over `recentMs`. */
  readonly recentTotalMs: number;
  readonly recentWorstFrameMs: number;
  /** Longest single contiguous slice in the kept frames: one call's own time
   *  on this window, nested slices for it included, other windows' excluded.
   *  This is how long the window held the thread in one go. */
  readonly recentWorstSliceMs: number;
  /** The longest slice since the window was first charged (or `reset`). */
  readonly worstSliceMs: number;
  readonly worstSliceKind: WindowBudgetKind | null;
  /** Consecutive closed frames, ending with the newest, over `budgetMs`. */
  readonly overBudgetStreak: number;
  /** Self time by kind since first charged (or `reset`). */
  readonly byKind: Readonly<Record<WindowBudgetKind, number>>;
  readonly totalMs: number;
  readonly slices: number;
}

/** What one closed frame cost, delivered to subscribers. */
export interface WindowBudgetFrame {
  /** When the frame closed, on the ledger's clock. */
  readonly at: number;
  /** Time since the previous close. */
  readonly intervalMs: number;
  /** Self time charged to any window during the frame. */
  readonly chargedMs: number;
  /** Windows charged during this frame, or still on an over-budget streak. */
  readonly windows: readonly WindowBudgetReading[];
}

interface OpenSlice {
  readonly token: number;
  readonly record: WindowRecord;
  readonly kind: WindowBudgetKind;
  readonly start: number;
  /** Inclusive time of slices nested directly inside this one. */
  children: number;
  /** Time inside this slice spent on OTHER windows. */
  foreign: number;
}

class WindowRecord {
  readonly ring: Float64Array;
  readonly sliceRing: Float64Array;
  /** Frames written to the rings so far (the ring index is `count % size`). */
  count = 0;
  frameMs = 0;
  frameSliceMs = 0;
  worstSliceMs = 0;
  worstSliceKind: WindowBudgetKind | null = null;
  streak = 0;
  totalMs = 0;
  slices = 0;
  readonly byKind = new Map<WindowBudgetKind, number>();
  constructor(
    readonly frameId: WidgetId,
    frames: number,
  ) {
    this.ring = new Float64Array(frames);
    this.sliceRing = new Float64Array(frames);
  }
}

export class WindowBudgetLedger {
  readonly #now: () => number;
  readonly #frames: number;
  readonly budgetMs: number;
  readonly #records = new Map<WidgetId, WindowRecord>();
  readonly #stack: OpenSlice[] = [];
  readonly #listeners = new Set<(frame: WindowBudgetFrame) => void>();
  #token = 0;
  #forced = false;
  #detail = false;
  #active = false;
  #frameStart: number;
  #frameCharged = 0;
  /** A presenter closes frames itself once it has called `endFrame`. */
  #presenter = false;
  #frameClock: ((close: () => void) => void) | null = null;
  #closePending = false;

  constructor(options: WindowBudgetOptions) {
    this.#now = options.now;
    this.#frames = Math.max(1, Math.floor(options.frames ?? 60));
    this.budgetMs = options.budgetMs ?? 50;
    this.#frameStart = options.now();
  }

  /** Whether slices are being recorded. */
  get active(): boolean {
    return this.#active;
  }

  /** Whether detail kinds (`text`) are recorded: the debug flag only, since
   *  they cost a clock pair per measured paragraph. */
  get detail(): boolean {
    return this.#detail;
  }

  /** Record regardless of subscribers (the debug flag), with detail kinds. */
  setForced(on: boolean): void {
    this.#forced = on;
    this.#detail = on;
    this.#update();
  }

  /** Hear every closed frame. Subscribing turns accounting on. */
  subscribe(listener: (frame: WindowBudgetFrame) => void): () => void {
    this.#listeners.add(listener);
    this.#update();
    return () => {
      this.#listeners.delete(listener);
      this.#update();
    };
  }

  #update(): void {
    const active = this.#forced || this.#listeners.size > 0;
    if (active && !this.#active) {
      this.#frameStart = this.#now();
      this.#frameCharged = 0;
    }
    this.#active = active;
  }

  /**
   * A display frame source for hosts with no presenter of their own (the DOM
   * renderer, whose layout and painting are the browser's). While accounting
   * is on, the first charge after a close asks `request` for the next frame
   * and closes it there. A presenter that calls `endFrame` itself (the Skia
   * desktop) takes over and this goes quiet.
   */
  bindFrameClock(request: (close: () => void) => void): () => void {
    this.#frameClock = request;
    return () => {
      if (this.#frameClock === request) this.#frameClock = null;
    };
  }

  /** Open a slice on `frameId`. Returns 0, and reads no clock, when off. */
  begin(frameId: WidgetId, kind: WindowBudgetKind): number {
    if (!this.#active) return 0;
    let record = this.#records.get(frameId);
    if (!record) {
      record = new WindowRecord(frameId, this.#frames);
      this.#records.set(frameId, record);
    }
    const token = ++this.#token;
    this.#stack.push({ token, record, kind, start: this.#now(), children: 0, foreign: 0 });
    if (!this.#presenter && this.#frameClock && !this.#closePending) {
      this.#closePending = true;
      this.#frameClock(() => {
        this.#closePending = false;
        if (!this.#presenter) this.#closeFrame();
      });
    }
    return token;
  }

  /** A detail slice (`text`): recorded only in detail mode. */
  beginDetail(frameId: WidgetId, kind: WindowBudgetKind): number {
    return this.#detail ? this.begin(frameId, kind) : 0;
  }

  /** Close the slice `begin` returned. Slices left open above it (a caller
   *  that skipped its `end`) are closed with it. */
  end(token: number): void {
    if (token === 0) return;
    const stack = this.#stack;
    let index = stack.length - 1;
    while (index >= 0 && stack[index]!.token !== token) index--;
    if (index < 0) return; // reset since, or never recorded
    const now = this.#now();
    while (stack.length > index) this.#close(stack.pop()!, now);
  }

  #close(slice: OpenSlice, now: number): void {
    const inclusive = Math.max(0, now - slice.start);
    const self = Math.max(0, inclusive - slice.children);
    const own = Math.max(0, inclusive - slice.foreign);
    const record = slice.record;
    record.frameMs += self;
    record.totalMs += self;
    record.slices++;
    record.byKind.set(slice.kind, (record.byKind.get(slice.kind) ?? 0) + self);
    this.#frameCharged += self;
    if (own > record.frameSliceMs) record.frameSliceMs = own;
    if (own > record.worstSliceMs) {
      record.worstSliceMs = own;
      record.worstSliceKind = slice.kind;
    }
    const parent = this.#stack.at(-1);
    if (parent) {
      parent.children += inclusive;
      parent.foreign += parent.record === record ? slice.foreign : inclusive;
    }
  }

  /**
   * Close the current frame: each window's charges since the last close
   * become its newest kept frame. A presenter calls this once per drawn frame;
   * dispatch between draws counts toward the frame that follows it.
   */
  endFrame(): void {
    this.#presenter = true;
    this.#closeFrame();
  }

  #closeFrame(): void {
    if (!this.#active) return;
    const at = this.#now();
    const intervalMs = at - this.#frameStart;
    this.#frameStart = at;
    const chargedMs = this.#frameCharged;
    this.#frameCharged = 0;
    const report = this.#listeners.size > 0;
    const windows: WindowBudgetReading[] = [];
    for (const record of this.#records.values()) {
      const slot = record.count % this.#frames;
      record.ring[slot] = record.frameMs;
      record.sliceRing[slot] = record.frameSliceMs;
      record.count++;
      const charged = record.frameMs > 0;
      record.streak = record.frameMs > this.budgetMs ? record.streak + 1 : 0;
      record.frameMs = 0;
      record.frameSliceMs = 0;
      if (report && (charged || record.streak > 0)) windows.push(this.#reading(record));
    }
    if (!report) return;
    const frame: WindowBudgetFrame = Object.freeze({
      at,
      intervalMs,
      chargedMs,
      windows: Object.freeze(windows),
    });
    for (const listener of this.#listeners) listener(frame);
  }

  /** One window's budget, or null when it has never been charged. */
  read(frameId: WidgetId): WindowBudgetReading | null {
    const record = this.#records.get(frameId);
    return record ? this.#reading(record) : null;
  }

  /** Every charged window's budget. */
  readings(): WindowBudgetReading[] {
    return [...this.#records.values()].map((record) => this.#reading(record));
  }

  /** Drop a window that is gone (its frame unmounted). */
  forget(frameId: WidgetId): void {
    this.#records.delete(frameId);
  }

  /** Clear every window's history and the open frame. */
  reset(): void {
    this.#records.clear();
    this.#stack.length = 0;
    this.#frameCharged = 0;
    this.#frameStart = this.#now();
  }

  #reading(record: WindowRecord): WindowBudgetReading {
    const kept = Math.min(record.count, this.#frames);
    const recentMs: number[] = [];
    let recentTotalMs = 0;
    let recentWorstFrameMs = 0;
    let recentWorstSliceMs = 0;
    for (let i = record.count - kept; i < record.count; i++) {
      const ms = record.ring[i % this.#frames]!;
      const slice = record.sliceRing[i % this.#frames]!;
      recentMs.push(ms);
      recentTotalMs += ms;
      if (ms > recentWorstFrameMs) recentWorstFrameMs = ms;
      if (slice > recentWorstSliceMs) recentWorstSliceMs = slice;
    }
    const byKind = {} as Record<WindowBudgetKind, number>;
    for (const kind of WINDOW_BUDGET_KINDS) byKind[kind] = record.byKind.get(kind) ?? 0;
    return Object.freeze({
      frameId: record.frameId,
      recentMs: Object.freeze(recentMs),
      lastFrameMs: kept ? recentMs[kept - 1]! : 0,
      recentTotalMs,
      recentWorstFrameMs,
      recentWorstSliceMs,
      worstSliceMs: record.worstSliceMs,
      worstSliceKind: record.worstSliceKind,
      overBudgetStreak: record.streak,
      byKind: Object.freeze(byKind),
      totalMs: record.totalMs,
      slices: record.slices,
    });
  }
}

// ── The page's ledger ───────────────────────────────────────────────────────

const DEBUG_FLAG = "yore.windows.budgetDebug";
/** At most one over-budget line per window per this many ms. */
const LOG_EVERY_MS = 1000;

let page: WindowBudgetLedger | null = null;
let flagChecked = false;
const labels = new Map<WidgetId, () => string>();

/** The page's ledger, shared by both renderers and the window system. */
export function windowBudget(): WindowBudgetLedger {
  page ??= new WindowBudgetLedger({ now: () => performance.now() });
  if (!flagChecked) checkFlag(page);
  return page;
}

function checkFlag(ledger: WindowBudgetLedger): void {
  let flag: string | null;
  try {
    flag = storageHost().local.get(DEBUG_FLAG);
  } catch {
    return; // No storage bound yet (a headless test); ask again next time.
  }
  flagChecked = true;
  if (flag === "1") installDebug(ledger);
}

/** Name a window for the dump (its app and title, read when dumped). */
export function describeBudgetWindow(frameId: WidgetId, label: () => string): void {
  labels.set(frameId, label);
}

/** A window that is gone: drop its history and name. */
export function forgetBudgetWindow(frameId: WidgetId): void {
  labels.delete(frameId);
  page?.forget(frameId);
}

function labelOf(frameId: WidgetId): string {
  try {
    return labels.get(frameId)?.() ?? "";
  } catch {
    return "";
  }
}

const round = (ms: number) => Math.round(ms * 10) / 10;

function installDebug(ledger: WindowBudgetLedger): void {
  const logged = new Map<WidgetId, number>();
  const logOverBudget = (frame: WindowBudgetFrame) => {
    for (const window of frame.windows) {
      if (window.lastFrameMs <= ledger.budgetMs) continue;
      const last = logged.get(window.frameId) ?? -Infinity;
      if (frame.at - last < LOG_EVERY_MS) continue;
      logged.set(window.frameId, frame.at);
      console.warn(
        `[window-budget] over budget: #${window.frameId} ${labelOf(window.frameId)} ` +
          `${round(window.lastFrameMs)}ms in one frame (budget ${ledger.budgetMs}ms), ` +
          `worst slice ${round(window.recentWorstSliceMs)}ms, streak ${window.overBudgetStreak}`,
      );
    }
  };
  let stop: (() => void) | null = null;
  /** The A/B toggle: off is exactly the cost of nobody reading the ledger. */
  const record = (on: boolean) => {
    ledger.setForced(on);
    stop?.();
    stop = on ? ledger.subscribe(logOverBudget) : null;
    return on;
  };
  record(true);
  const rows = () =>
    ledger
      .readings()
      .sort((a, b) => b.recentTotalMs - a.recentTotalMs || b.totalMs - a.totalMs)
      .map((reading) => ({
        frame: reading.frameId,
        window: labelOf(reading.frameId),
        lastMs: round(reading.lastFrameMs),
        recentMs: round(reading.recentTotalMs),
        worstFrameMs: round(reading.recentWorstFrameMs),
        worstSliceMs: round(reading.worstSliceMs),
        worstKind: reading.worstSliceKind,
        streak: reading.overBudgetStreak,
        ...Object.fromEntries(
          WINDOW_BUDGET_KINDS.map((kind) => [kind, round(reading.byKind[kind])]),
        ),
        totalMs: round(reading.totalMs),
        slices: reading.slices,
      }));
  (globalThis as { yoreWindowBudget?: unknown }).yoreWindowBudget = {
    ledger,
    read: (frameId: WidgetId) => ledger.read(frameId),
    rows,
    reset: () => ledger.reset(),
    record,
    dump() {
      const table = rows();
      console.log(
        `[window-budget] ${table.length} windows; recent = last ${ledger.readings()[0]?.recentMs.length ?? 0} ` +
          `frames; budget ${ledger.budgetMs}ms/frame; self time, ms`,
      );
      console.table(table);
      return table;
    },
  };
  console.info(`[window-budget] charging main-thread time per window (${DEBUG_FLAG})`);
}
