import { requiredValue as checkedInvariant } from "../required-value.ts";
import { propertyAt } from "../../std/record.ts";
// Skia paint-outcome trace — why each root painted the way it did, and why
// the frame was drawn at all.
//
//   localStorage["yore.skia.paintTraceDebug"] = "1"   // then reload
//   yoreSkiaPaint.reset()                             // start a sample
//   yoreSkiaPaint.dump()                              // per-root outcomes, causes
//   yoreSkiaPaint.frames()                            // the last 240 frames
//
// A window's paint also carries `geometry`: where its raster was placed
// (position, scale, origin, device-pixel phase) and which picture inputs
// changed since the previous frame, so a dragged window's re-records name
// their cause.
//
// Why it exists: the frame profiler (`yore.skia.performance`) counts how
// many roots reused their picture and how many painted `direct`, but not
// WHY a root painted direct (mirrors, an animating painter, widget motion, a
// sampled surface, too many misses, the budget) or which nodes made it so,
// and not what asked for the frame. A desktop that never goes idle needs the
// second answer; a root that never caches needs the first. The renderer
// records each paint outcome where it chooses it (`SkiaTree.prepare`, for
// windows and display lists); the desktop environment records every frame request
// with its immediate caller and, while the flag is on, the nearest stack
// frames above the renderer.
//
// With the flag off every function returns before reading a clock, making a
// string or calling a thunk: detail and cause may be thunks for that reason.

import { storageHost, storageHostBound } from "../storage-host.ts";

const FLAG = "yore.skia.paintTraceDebug";
/** How many frames the ring keeps. */
export const PAINT_TRACE_FRAMES = 240;
/** Causes kept per frame; the rest are counted. */
export const CAUSES_PER_FRAME = 32;

export type PaintOutcome =
  | "reused"
  | "repainted"
  | "recorded"
  | "held"
  | {
      readonly direct:
        | "caching-off"
        | "mirrors"
        | "painter-animating"
        | "motion"
        | "samples-surfaces"
        | "misses"
        | "budget";
    };

export interface PaintTraceCause {
  readonly cause: string;
  /** Raised while the previous frame was drawing. */
  readonly during?: true;
  /** The immediate caller, then the nearest frames above the renderer. */
  readonly stack?: readonly string[];
}

/** Where a window raster was placed this frame (window roots only). */
export interface PaintTraceGeometry {
  /** The window's desktop position and the device scale. */
  readonly left: number;
  readonly top: number;
  readonly scale: number;
  /** The raster's top-left, window-relative, as this frame computed it. */
  readonly origin: { readonly left: number; readonly top: number };
  /** The raster's device-pixel phase: `frac((left - 16) * scale)` per axis. */
  readonly phase: { readonly x: number; readonly y: number };
  /** The picture inputs that differ from the previous frame's, if any. */
  readonly changed: string;
}

export interface PaintTracePaint {
  readonly root: number;
  readonly kind: "window" | "displayList";
  /** `reused`, `repainted`, `recorded`, `held`, `direct:<reason>`, or
   *  `BLIT_SKIPPED` when a compose did not draw the prepared root. */
  readonly outcome: string;
  readonly detail?: string;
  readonly geometry?: PaintTraceGeometry;
}

export interface PaintTraceFrame {
  readonly frame: number;
  readonly at: number;
  readonly causes: PaintTraceCause[];
  readonly droppedCauses: number;
  readonly paints: PaintTracePaint[];
}

interface OpenFrame {
  frame: number;
  at: number;
  causes: PaintTraceCause[];
  droppedCauses: number;
  paints: PaintTracePaint[];
}

let on: boolean | undefined;
/** The last read threw: the flag is read again at the next frame, not on
 *  every call (the trace is asked many times a frame). */
let readFailed = false;
let installed = false;
let ring: OpenFrame[] = [];
let frameNumber = 0;
let depth = 0;
let open: OpenFrame | null = null;
let pending: PaintTraceCause[] = [];
let pendingDropped = 0;
const labels = new Map<number, string>();

/** True while the trace records. Reads the flag once it can: with no
 *  storage bound yet (a headless test, an early frame) the trace is off for
 *  now and the flag is read again later; after a read that throws, it is
 *  read again at the next frame (`beginPaintTraceFrame`). */
export function paintTraceEnabled(): boolean {
  if (on === undefined) {
    if (!storageHostBound() || readFailed) return false;
    let value: boolean;
    try {
      value = storageHost().local.get(FLAG) === "1";
    } catch {
      readFailed = true;
      return false;
    }
    on = value;
    if (on) install();
  }
  return on;
}

/** Forget the flag, so the next `paintTraceEnabled` reads storage again (tests). */
export function resetPaintTraceFlag(): void {
  on = undefined;
  readFailed = false;
}

/** Turn the trace on or off without the flag (tests, a console session). */
export function setPaintTraceEnabled(value: boolean): void {
  on = value;
  if (value) install();
}

function install(): void {
  if (installed) return;
  installed = true;
  (globalThis as { yoreSkiaPaint?: unknown }).yoreSkiaPaint = {
    dump,
    frames: () =>
      ring.map((frame) => ({
        ...frame,
        causes: frame.causes.map((cause) => ({ ...cause })),
        paints: frame.paints.map((paint) => ({ ...paint })),
      })),
    reset: () => {
      ring = [];
      pending = [];
      pendingDropped = 0;
      labels.clear();
    },
  };
}

/** A frame starts drawing: the causes raised since the last one are its own. */
export function beginPaintTraceFrame(): void {
  // A flag read that threw is tried again once a frame.
  readFailed = false;
  if (!paintTraceEnabled()) return;
  if (depth++ > 0) return;
  open = {
    frame: frameNumber++,
    at: performance.now(),
    causes: pending,
    droppedCauses: pendingDropped,
    paints: [],
  };
  pending = [];
  pendingDropped = 0;
}

export function endPaintTraceFrame(): void {
  if (!on) {
    depth = 0;
    open = null;
    return;
  }
  if (depth === 0 || --depth > 0) return;
  if (!open) return;
  ring.push(open);
  if (ring.length > PAINT_TRACE_FRAMES) ring.splice(0, ring.length - PAINT_TRACE_FRAMES);
  open = null;
}

/** Where a root's paint outcome was chosen. `label` names the root (its
 *  kind, role and box) the first time it is seen. */
export function notePaint(
  rootId: number,
  kind: "window" | "displayList",
  outcome: PaintOutcome,
  detail?: string | (() => string),
  label?: () => string,
  geometry?: () => PaintTraceGeometry | undefined,
): void {
  if (!paintTraceEnabled()) return;
  if (label && !labels.has(rootId)) labels.set(rootId, label());
  const frame = open;
  if (!frame) return;
  const text = typeof outcome === "string" ? outcome : `direct:${outcome.direct}`;
  const resolved = typeof detail === "function" ? detail() : detail;
  const placed = geometry?.();
  frame.paints.push({
    root: rootId,
    kind,
    outcome: text,
    ...(resolved === undefined ? {} : { detail: resolved }),
    ...(placed === undefined ? {} : { geometry: placed }),
  });
}

/** The outcome a compose records for a root it did not draw because the
 *  root lies outside the frame's output damage. */
export const BLIT_SKIPPED = "blit:skipped outside damage";

/** A compose left a prepared root undrawn: nothing of it is in the frame's
 *  output damage. Recorded beside the root's prepare outcome. */
export function noteBlitSkipped(
  rootId: number,
  kind: "window" | "displayList",
  outcome: typeof BLIT_SKIPPED | typeof BLIT_OCCLUDED = BLIT_SKIPPED,
): void {
  if (!paintTraceEnabled()) return;
  open?.paints.push({ root: rootId, kind, outcome });
}

/** The outcome a compose records for a root it did not draw because what of
 *  it lies in the output damage is all under opaque roots above it. */
export const BLIT_OCCLUDED = "blit:skipped occluded";

/** Why a frame was asked for: called where the desktop's `invalidate()` or
 *  `schedule()` is reached. */
export function noteFrameCause(cause: string | (() => string)): void {
  if (!paintTraceEnabled()) return;
  if (pending.length >= CAUSES_PER_FRAME) {
    pendingDropped++;
    return;
  }
  const entry: PaintTraceCause = {
    cause: typeof cause === "function" ? cause() : cause,
    ...(open ? { during: true as const } : {}),
    stack: callerFrames(new Error().stack),
  };
  pending.push(entry);
}

const OWN_FRAMES = /skia-paint-trace\.ts|skia-desktop-environment\.ts/;
const RENDERER_FRAMES = /\/sdk\/platform\/renderer\//;

/** The first frame outside this module and the desktop environment, then
 *  the two nearest frames outside the renderer (or the next renderer frames
 *  when nothing above the renderer is on the stack: a timer, a promise). */
function callerFrames(stack: string | undefined): string[] {
  if (!stack) return [];
  const frames = stack
    .split("\n")
    .map((line) => line.trim().replace(/^at /, ""))
    .filter((line) => line && !/^Error\b/.test(line) && !OWN_FRAMES.test(line))
    .map(shortFrame);
  if (frames.length === 0) return [];
  const [via, ...rest] = frames;
  const above = rest.filter((frame) => !RENDERER_FRAMES.test(frame)).slice(0, 2);
  return [checkedInvariant(via, "required via"), ...(above.length ? above : rest.slice(0, 2))];
}

/** Drop the origin and a dev server's query string from a stack frame. */
function shortFrame(frame: string): string {
  return frame.replace(/[a-z]+:\/\/[^/\s)]+/g, "").replace(/\?[^:\s)]*(?=:\d)/g, "");
}

interface RootSummary {
  label?: string;
  kind: string;
  outcomes: Record<string, number>;
  details: Record<string, number>;
}

function dump() {
  const roots: Record<string, RootSummary> = {};
  const causes: Record<string, number> = {};
  const stacks: Record<string, Record<string, number>> = {};
  for (const frame of ring) {
    for (const paint of frame.paints) {
      const root = propertyAt(roots, String(paint.root)) ?? {
        ...(labels.has(paint.root) ? { label: labels.get(paint.root) } : {}),
        kind: paint.kind,
        outcomes: {},
        details: {},
      };
      roots[paint.root] = root;
      root.outcomes[paint.outcome] = (root.outcomes[paint.outcome] ?? 0) + 1;
      if (paint.detail !== undefined)
        root.details[paint.detail] = (root.details[paint.detail] ?? 0) + 1;
    }
    for (const cause of frame.causes) {
      causes[cause.cause] = (causes[cause.cause] ?? 0) + 1;
      if (cause.stack?.length) {
        const byStack = (stacks[cause.cause] ??= {});
        const key = cause.stack.join(" <- ");
        byStack[key] = (byStack[key] ?? 0) + 1;
      }
    }
  }
  const summary = { frames: ring.length, roots, causes, stacks };
  console.log("[skia-paint]", summary);
  return summary;
}
