// Executor decoration mode — how classic Mac windows appear on the pc
// desktop. Mirrors Wine's settings seam (js/apps/wine/settings.ts):
//
//   "frameless" — (default) rootless: every Mac window is a real pc window
//                 with its own Platinum frame (CSD), the menubar is a strip
//                 at the top of the pc desktop while Executor is focused,
//                 and dropdowns overlay the desktop. The engine runs with
//                 per-window backing buffers (PC_ROOTLESS_WINDOWS=1).
//   "framed"    — the whole 640×480 Mac screen lives inside one pc window
//                 (the classic mode; also the fallback for software that
//                 draws straight to screen memory).
//
// Persisted in localStorage so it's a user preference, not a rebuild. Kept
// DOM-free (localStorage only) so the module stays bun-importable.

export type ExecutorDecorations = "frameless" | "framed";

const KEY = "cb.executor.decorations";
const DEFAULT: ExecutorDecorations = "frameless";

export function executorDecorations(): ExecutorDecorations {
  const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } }).localStorage;
  try {
    return ls?.getItem(KEY) === "framed" ? "framed" : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

export function setExecutorDecorations(mode: ExecutorDecorations): void {
  const ls = (globalThis as { localStorage?: { setItem(k: string, v: string): void } })
    .localStorage;
  try {
    ls?.setItem(KEY, mode);
  } catch {
    /* private mode / disabled storage — falls back to default next read */
  }
}
