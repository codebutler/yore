// Wine decoration mode — how a guest window is framed on the pc desktop.
// Mirrors the two modes a real Wayland desktop (and pc's own Greenfield
// compositor) negotiates per client:
//
//   "native"  — (default) client-side decorations: the guest's Win98
//               titlebar/border ARE the frame, mounted in a chromeless
//               (no-titlebar, wl-csd) pc window with no pc frame at all. Like
//               pc's CSD Wayland clients — the authentic Win98 look.
//   "managed" — pc is the window manager: pc's titlebar is the frame, the
//               guest's own Win98 caption/border are never drawn. (Real
//               Wine's default under X11/macOS.)
//
// Persisted in localStorage so it's a user preference, not a rebuild. Kept
// DOM-free (localStorage only) so the module stays bun-importable.

export type WineDecorations = "managed" | "native";

const KEY = "cb.wine.decorations";
const DEFAULT: WineDecorations = "native";

export function wineDecorations(): WineDecorations {
  const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } }).localStorage;
  try {
    return ls?.getItem(KEY) === "managed" ? "managed" : DEFAULT;
  } catch {
    return DEFAULT;
  }
}

export function setWineDecorations(mode: WineDecorations): void {
  const ls = (globalThis as { localStorage?: { setItem(k: string, v: string): void } })
    .localStorage;
  try {
    ls?.setItem(KEY, mode);
  } catch {
    /* private mode / disabled storage — falls back to default next read */
  }
}

// ── Runner (#594) ───────────────────────────────────────────────────────────
// Where the interpreter stack runs:
//
//   "worker"  — (default) the whole wine-assembly runtime lives in a dedicated
//               Worker (wine-worker-shell.ts) so a runaway guest program can't
//               freeze the tab.
//   "main"    — the legacy main-thread driver (wine-window.ts), kept as an
//               escape hatch while #594 stabilizes. No UI — flip from the
//               console: localStorage["cb.wine.runner"] = "main".
//
// Same DOM-free localStorage pattern as wineDecorations above.

// ── Cursor-pipeline debug logging ───────────────────────────────────────────
// localStorage["cb.wine.cursorDebug"] = "1" → both drivers narrate the whole
// cursor path to the console ([wine-cursor] lines): per-move hit-test codes,
// guest post-queue depth, every set_cursor from the guest, transition resets,
// and post drops. For diagnosing "the cursor didn't change" reports.

export function wineCursorDebug(): boolean {
  const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } }).localStorage;
  try {
    return ls?.getItem("cb.wine.cursorDebug") === "1";
  } catch {
    return false;
  }
}

export type WineRunner = "worker" | "main";

const RUNNER_KEY = "cb.wine.runner";
const RUNNER_DEFAULT: WineRunner = "worker";

export function wineRunner(): WineRunner {
  const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } }).localStorage;
  try {
    return ls?.getItem(RUNNER_KEY) === "main" ? "main" : RUNNER_DEFAULT;
  } catch {
    return RUNNER_DEFAULT;
  }
}

export function setWineRunner(mode: WineRunner): void {
  const ls = (globalThis as { localStorage?: { setItem(k: string, v: string): void } })
    .localStorage;
  try {
    ls?.setItem(RUNNER_KEY, mode);
  } catch {
    /* private mode / disabled storage — falls back to default next read */
  }
}
