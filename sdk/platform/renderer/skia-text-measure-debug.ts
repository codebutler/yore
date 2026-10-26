/** Opt-in counters for synchronous SkParagraph work, grouped by renderer frame. */
let enabled = false;
let frame = 0;
let layouts = 0;
let worstFrameLayouts = 0;
let worstLayoutMs = 0;
let totalLayouts = 0;

export function beginTextMeasureFrame(): void {
  try {
    enabled =
      (
        globalThis as { localStorage?: { getItem(key: string): string | null } }
      ).localStorage?.getItem("yore.skia.textMeasureDebug") === "1";
  } catch {
    enabled = false;
  }
  if (!enabled) return;
  worstFrameLayouts = Math.max(worstFrameLayouts, layouts);
  layouts = 0;
  frame++;
  Object.assign(globalThis, {
    yoreTextMeasure: {
      dump: () => ({
        frame,
        totalLayouts,
        worstFrameLayouts: Math.max(worstFrameLayouts, layouts),
        worstLayoutMs,
      }),
      reset: () => {
        layouts = 0;
        worstFrameLayouts = 0;
        worstLayoutMs = 0;
        totalLayouts = 0;
      },
    },
  });
}

export function textMeasureLayout(layout: () => void, length: number, width: number): void {
  if (!enabled) return layout();
  const started = performance.now();
  layouts++;
  totalLayouts++;
  try {
    layout();
  } finally {
    const ms = performance.now() - started;
    worstLayoutMs = Math.max(worstLayoutMs, ms);
    if (ms > 50) console.debug("[skia-textMeasure]", { frame, length, width, ms });
  }
}
