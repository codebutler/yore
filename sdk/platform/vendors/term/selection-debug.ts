// Opt in before opening Terminal: localStorage["yore.terminal.selectionDebug"]="1".
// yoreTerminalSelection.dump() shows input-to-paint delay; no text is recorded.
export function watchSelectionPaint(
  surface: HTMLElement,
  onRender: (callback: () => void) => { dispose(): void },
): () => void {
  try {
    if (localStorage.getItem("yore.terminal.selectionDebug") !== "1") return () => {};
  } catch {
    return () => {};
  }
  type Sample = { delayMs: number; moves: number; visibility: string };
  const target = globalThis as typeof globalThis & {
    yoreTerminalSelection?: { samples: Sample[]; dump(): void };
  };
  const debug = (target.yoreTerminalSelection ??= {
    samples: [],
    dump() {
      console.table(this.samples);
    },
  });
  let dragging = false;
  let started = 0;
  let moves = 0;
  const down = (event: MouseEvent) => {
    if (event.button === 0) dragging = true;
  };
  const move = () => {
    if (!dragging) return;
    if (!moves) started = performance.now();
    moves++;
  };
  const up = () => {
    dragging = false;
  };
  const subscription = onRender(() => {
    if (!moves) return;
    debug.samples.push({
      delayMs: Math.round((performance.now() - started) * 10) / 10,
      moves,
      visibility: document.visibilityState,
    });
    if (debug.samples.length > 200) debug.samples.shift();
    moves = 0;
  });
  surface.addEventListener("mousedown", down, true);
  document.addEventListener("mousemove", move, true);
  document.addEventListener("mouseup", up, true);
  return () => {
    subscription.dispose();
    surface.removeEventListener("mousedown", down, true);
    document.removeEventListener("mousemove", move, true);
    document.removeEventListener("mouseup", up, true);
  };
}
