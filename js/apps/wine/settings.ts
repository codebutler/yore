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

// localStorage["cb.wine.focusDebug"] = "1" → narrate host-focus edges
// ([wine-focus] lines) when the Wine group loses/gains pc activation.
export function wineFocusDebug(): boolean {
  const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } }).localStorage;
  try {
    return ls?.getItem("cb.wine.focusDebug") === "1";
  } catch {
    return false;
  }
}

// localStorage["cb.wine.treeDebug"] = "1" → the guest window tree is dumped
// every 3s for the first minute ([wine-tree] lines): hwnd, class, title,
// geometry, visible/child, parent. Layout bugs in MFC apps (Comic Chat's
// nested splitters) are all "which window ended up where" — read the tree
// instead of guessing which pane is blank.
export function wineTreeDebug(): boolean {
  const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } }).localStorage;
  try {
    return ls?.getItem("cb.wine.treeDebug") === "1";
  } catch {
    return false;
  }
}

// localStorage["cb.wine.sockDebug"] = "1" → narrate winsock traffic
// ([wine-sock] lines: connect/send/recv). Read on the MAIN thread only —
// worker/guest-main.ts has no `localStorage` (dedicated Workers don't get
// one), so this value must ride BootMessage.sockDebug, same as
// cursorDebug/treeDebug/verbose above.
export function wineSockDebug(): boolean {
  const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } }).localStorage;
  try {
    return ls?.getItem("cb.wine.sockDebug") === "1";
  } catch {
    return false;
  }
}

// localStorage["cb.wine.comicFakeJoin"] — Comic Chat: whether to inject a
// synthetic JOIN/353/366 handshake + cooked SAY instead of waiting for the
// guest's own real IRC JOIN. Defaults ON ("1"-equivalent) unless explicitly
// set to "0". Read on the MAIN thread and passed via BootMessage.comicFakeJoin
// — like wineSockDebug above, worker/guest-main.ts cannot read localStorage
// directly (no such global inside a dedicated Worker); a prior version tried
// to and the flag silently never took effect regardless of what was stored.
export function wineComicFakeJoin(): boolean {
  const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } }).localStorage;
  try {
    return ls?.getItem("cb.wine.comicFakeJoin") !== "0";
  } catch {
    return true;
  }
}

// ── Engine selection (assembly vs BoxedWine) ────────────────────────────────
// `boxed` runs catalog / Open… PEs via zip-on-the-fly into MEMFS (vendored
// ski32/putty zips remain a fast path — see engines/boxed/packages.ts).
// Default remains wine-assembly.

export type WineEngine = "assembly" | "boxed";

const ENGINE_KEY = "cb.wine.engine";

/** Catalog toolbar / prefs options (value → localStorage). */
export const WINE_ENGINE_OPTIONS: ReadonlyArray<{ value: WineEngine; label: string }> = [
  { value: "assembly", label: "Assembly" },
  { value: "boxed", label: "BoxedWine" },
];

export function wineEngine(): WineEngine {
  const ls = (globalThis as { localStorage?: { getItem(k: string): string | null } }).localStorage;
  try {
    return ls?.getItem(ENGINE_KEY) === "boxed" ? "boxed" : "assembly";
  } catch {
    return "assembly";
  }
}

export function setWineEngine(engine: WineEngine): void {
  const ls = (
    globalThis as {
      localStorage?: {
        setItem(k: string, v: string): void;
        removeItem(k: string): void;
      };
    }
  ).localStorage;
  try {
    if (engine === "assembly") ls?.removeItem(ENGINE_KEY);
    else ls?.setItem(ENGINE_KEY, engine);
  } catch {
    /* private mode */
  }
}

/** One-line hint for the catalog status bar. */
export function wineEngineStatus(engine: WineEngine = wineEngine()): string {
  return engine === "boxed"
    ? "Engine: BoxedWine — any PE; framed until winepc.drv FS zip; TCP/UDP + SyncVfs host ready"
    : "Engine: Assembly — wine-assembly (default)";
}
