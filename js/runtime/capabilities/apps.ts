// pc-os/apps — app-launch + registry facade exposed to privileged chrome
// compartments via the elevated module map. Formalises boot's existing
// `launch` closure into a stable, inert-contract capability.
//
// Chrome units (taskbar, desktop-shell, Start menu) call launch() / quit() /
// appsByKind() here; they never hold a DOM node, a promise of a DOM node, or
// any host object. Every return is plain data or void.
//
// HOST REALM: this file is a host-realm facade (js/lib/pc-os/**). The host
// impls are bound to it at boot via setAppsHost() before any chrome compartment
// runs. Host APIs are reached via globalThis.* (the pc-os/theme convention) so
// the DOM-ban lint stays clean on the shared surface file. Only chrome ids get
// this in their module map (buildChromeModuleMap); regular apps never see it.
//
// INERT CONTRACT — everything that crosses the membrane is plain data / void:
//   launch(id: string): void               — fire-and-forget; errors are host-logged
//   toggleVisibility(id: string): void     — v1 toggleAppVisibility semantics:
//                                            launch if not running, minimize if
//                                            active/visible, restore if minimized
//   appsByKind(kind: string): AppInfo[]    — snapshot of inert {id,title,icon,kind}
//   quit(id: string): void                 — graceful quit (onQuit hook)
//
// No window handle, HTMLElement, Promise<HTMLElement>, or any host object
// appears in any return type. All state reads return frozen plain-data structs.
//
// Usage (chrome compartment via require("pc-os/apps")):
//   const { launch, appsByKind } = require("pc-os/apps");
//   launch("calc");
//   const apps = appsByKind("app");   // [{id,title,icon,kind}, ...]

/** Inert descriptor returned by appsByKind(). Plain frozen data — no DOM. */
export interface AppInfo {
  readonly id: string;
  readonly title: string;
  /** px-style icon name (e.g. "px-calculator"). */
  readonly icon: string;
  /** Registry kind: "app" | "game" | "wallpaper" | "saver". */
  readonly kind: string;
  /** Optional display label (differs from title for entries like Filer/"PC"). */
  readonly label?: string;
  /** Start-menu category id (e.g. "desk", "game"). */
  readonly category?: string;
}

/** Host implementation wired in by boot before any chrome compartment runs. */
export interface AppsHostImpl {
  launch(id: string): void;
  toggleVisibility(id: string): void;
  appsByKind(kind: string): AppInfo[];
  quit(id: string): void;
  launchVisual(id: string, kind: "wallpaper" | "saver"): Promise<void>;
  stopVisual(): void;
  currentVisualId(): string | null;
  openUrl(url: string): void;
}

// The single host impl slot. Boot calls setAppsHost() once before loadChrome.
let _host: AppsHostImpl | null = null;

/** Wire the host implementation (called once by boot.ts). */
export function setAppsHost(impl: AppsHostImpl): void {
  _host = impl;
}

// ── Public capability surface (the module the compartment imports) ────────────

/**
 * Launch an app by id. Fire-and-forget — errors are logged by the host.
 * If the app is already running, this opens an additional window (same
 * semantics as clicking the app in the Start menu a second time).
 */
export function launch(id: string): void {
  _host?.launch(id);
}

/**
 * Toggle app visibility — v1 `toggleAppVisibility` semantics:
 *   - Not running → launch (same as launch(id)).
 *   - Running + visible/active → minimize.
 *   - Running + minimized → restore + activate.
 * Used by taskbar task-buttons and tray icons (single-click).
 */
export function toggleVisibility(id: string): void {
  _host?.toggleVisibility(id);
}

/**
 * Returns a snapshot of all registered apps of the given kind.
 * Each element is a frozen inert descriptor — no DOM, no live references.
 * Returns [] if the host is not yet wired or no apps match the kind.
 *
 * @param kind  "app" | "game" | "wallpaper" | "saver"
 */
export function appsByKind(kind: string): AppInfo[] {
  return _host?.appsByKind(kind) ?? [];
}

/**
 * Gracefully quit an app (runs the app's onQuit hook if registered).
 * No-op if the id is unknown.
 */
export function quit(id: string): void {
  _host?.quit(id);
}

/**
 * Launch a visual-kind app (wallpaper or screensaver). Stops any currently
 * active visual first (mutual exclusion). The app must export
 * `{ start(): void; stop(): void; isActive(): boolean }`.
 */
export function launchVisual(id: string, kind: "wallpaper" | "saver"): Promise<void> {
  return _host?.launchVisual(id, kind) ?? Promise.resolve();
}

/**
 * Stop the currently active wallpaper or screensaver. No-op if none is active.
 * The blueprint-grid wallpaper is restored after a wallpaper stop.
 */
export function stopVisual(): void {
  _host?.stopVisual();
}

/**
 * Returns the id of the currently active wallpaper or screensaver, or null if
 * none is active (the blueprint grid is the default, not a "visual" in this
 * sense). Inert: returns a string or null, never a DOM node.
 */
export function currentVisualId(): string | null {
  return _host?.currentVisualId() ?? null;
}

/**
 * Open an external URL in a new browser tab. Mirrors v1's `window.open` for
 * link shortcuts (codebutler.com, GitHub) — the compartment has no window.open,
 * so this capability bridges it. Only string param, void return: no DOM-lib
 * type crosses the seam.
 */
export function openUrl(url: string): void {
  _host?.openUrl(url);
}
