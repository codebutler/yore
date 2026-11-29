import { storageHost } from "../storage-host.ts";

/** Opt-in counters for synchronous SkParagraph work, grouped by renderer frame. */
let enabled = false;
let initialized = false;
let frame = 0;
let layouts = 0;
let worstFrameLayouts = 0;
let worstLayoutMs = 0;
let totalLayouts = 0;

function initialize(): void {
  if (initialized) return;
  initialized = true;
  try {
    enabled = storageHost().local.get("yore.skia.textMeasureDebug") === "1";
  } catch {
    enabled = false;
  }
  if (!enabled) return;
  Object.assign(globalThis, {
    yoreTextMeasure: {
      dump: textMeasureStats,
      reset: () => {
        layouts = 0;
        worstFrameLayouts = 0;
        worstLayoutMs = 0;
        totalLayouts = 0;
      },
    },
  });
}

/** Private diagnostic values are available to either host, without a browser global. */
export function textMeasureStats(): {
  frame: number;
  totalLayouts: number;
  worstFrameLayouts: number;
  worstLayoutMs: number;
} {
  return {
    frame,
    totalLayouts,
    worstFrameLayouts: Math.max(worstFrameLayouts, layouts),
    worstLayoutMs,
  };
}

/** Flag is read once; reload after toggling it. Nothing is installed per frame. */
export function beginTextMeasureFrame(): void {
  initialize();
  if (!enabled) return;
  worstFrameLayouts = Math.max(worstFrameLayouts, layouts);
  layouts = 0;
  frame++;
}

export function textMeasureTrace(event: string, detail: Record<string, unknown>): void {
  initialize();
  if (enabled) console.debug("[skia-textMeasure]", { event, frame, ...detail });
}

export function textMeasureLayout(layout: () => void, length: number, width: number): void {
  initialize();
  if (!enabled) {
    layout();
    return;
  }
  const started = performance.now();
  layouts++;
  totalLayouts++;
  try {
    layout();
  } finally {
    const ms = performance.now() - started;
    worstLayoutMs = Math.max(worstLayoutMs, ms);
    if (ms > 50)
      console.debug("[skia-textMeasure]", { frame, length, width, ms, stack: new Error().stack });
  }
}
