// pc-os/apps — app-launch + registry facade exposed to privileged chrome
// compartments via the elevated module map. Formalises boot's existing
// `launch` closure into a stable, inert-contract capability.
//
// Chrome units (taskbar, desktop, Start menu) call launch() / quit() /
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
import { createSignal } from "solid";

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

/**
 * Inert snapshot of a running window for the taskbar task strip.
 * Plain frozen data — no HTMLElement, no DOM, no live reference.
 */
export interface TaskWindow {
  readonly instanceKey: string;
  readonly title: string;
  readonly icon: string;
  /** Raster avatar URL (Buddies IM windows), if set. */
  readonly iconImg?: string;
  /** Override label (win task-label attr), if set. */
  readonly taskLabel?: string;
  readonly minimized: boolean;
  readonly maximized: boolean;
  /** True when this window currently holds keyboard focus / activation. */
  readonly active: boolean;
  readonly attention: boolean;
  readonly group?: string;
  /** Whether this window earns a taskbar button. */
  readonly taskbarEligible: boolean;
  readonly canMinimize: boolean;
  readonly canMaximize: boolean;
  readonly canClose: boolean;
  /**
   * VFS path for the app's .app bundle (e.g. "/Apps/Tools/Calc.app").
   * Present when the window belongs to a registered app with a known category.
   * Used by the task-button context menu Pin / Unpin row.
   */
  readonly appPath?: string;
}

/** Host implementation wired in by boot before any chrome compartment runs. */
export interface AppsHostImpl {
  launch(id: string, arg?: string): void;
  toggleVisibility(id: string): void;
  appsByKind(kind: string): AppInfo[];
  quit(id: string): void;
  launchVisual(id: string, kind: "wallpaper" | "saver"): Promise<void>;
  stopVisual(): void;
  currentVisualId(): string | null;
  openUrl(url: string): void;
  // ── Running-window snapshot surface (for taskbar task strip) ────────────
  windows(): TaskWindow[];
  onWindowsChange(cb: () => void): () => void;
  activateWindow(key: string): void;
  minimizeWindow(key: string): void;
  restoreWindow(key: string): void;
  maximizeWindow(key: string): void;
  toggleMaximize(key: string): void;
  closeWindow(key: string): void;
  deactivateWindows(): void;
  requestAttention(key: string): void;
  // ── Pin-to-taskbar helpers (for task-button context menu) ────────────────
  isPinnedToTaskbar(targetPath: string): Promise<boolean>;
  findPinByTarget(targetPath: string): Promise<string | null>;
  pinToTaskbar(spec: { name?: string; label?: string; target?: string; icon?: string }): Promise<void>;
  unpinFromTaskbar(pinPath: string): Promise<void>;
  // ── Start menu toggle (for Start button) ────────────────────────────────
  toggleStartMenu(): void;
  isStartMenuOpen(): boolean;
  onStartMenuChange(cb: (open: boolean) => void): () => void;
}

// The single host impl slot. Boot calls setAppsHost() once before loadChrome.
let _host: AppsHostImpl | null = null;

// Reactive window-list version. Reading windows() inside a Solid tracking scope
// (a chrome widget's effect / accessor child) subscribes to this; setAppsHost
// bridges the host's onWindowsChange to bump it, so the taskbar/desktop
// re-derive their per-window UI DECLARATIVELY instead of pulling a snapshot on
// each manual notification. Outside a tracking scope the read is a harmless
// no-op, so non-reactive callers (event handlers, the strip's order bookkeeping)
// are unaffected.
const [windowsVersion, bumpWindowsVersion] = createSignal(0);

/** Wire the host implementation (called once by boot.ts). */
export function setAppsHost(impl: AppsHostImpl): void {
  _host = impl;
  // Bridge imperative change notifications into the reactive signal so windows()
  // is a live reactive source, not just a snapshot.
  impl.onWindowsChange(() => bumpWindowsVersion((v) => v + 1));
}

// ── Public capability surface (the module the compartment imports) ────────────

/**
 * Launch an app by id. Fire-and-forget — errors are logged by the host.
 * If the app is already running, this opens an additional window (same
 * semantics as clicking the app in the Start menu a second time). An optional
 * inert `arg` (a path) is delivered to the app's pc-os/lifecycle.onOpen handler
 * — the cross-app launch-argument seam (open a file in its owning app).
 */
export function launch(id: string, arg?: string): void {
  _host?.launch(id, arg);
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

// ── Running-window snapshot surface ──────────────────────────────────────────

/**
 * The current taskbar-eligible windows — a REACTIVE source. Each element is
 * plain frozen data (no HTMLElement). Read inside a Solid effect / accessor
 * child and the caller re-runs whenever the window set or any window's state
 * changes; read outside a tracking scope and it's a plain snapshot.
 */
export function windows(): TaskWindow[] {
  windowsVersion(); // subscribe the calling computation (no-op outside tracking)
  return _host?.windows() ?? [];
}

/**
 * Subscribe to running-window changes. The callback receives no arguments;
 * callers pull fresh state from windows() after each notification.
 * Returns a cancel function.
 */
export function onWindowsChange(cb: () => void): () => void {
  return _host?.onWindowsChange(cb) ?? (() => {});
}

/** Activate (focus/raise) the window with the given instanceKey. */
export function activateWindow(key: string): void {
  _host?.activateWindow(key);
}

/** Minimize the window with the given instanceKey. */
export function minimizeWindow(key: string): void {
  _host?.minimizeWindow(key);
}

/** Restore a minimized window. */
export function restoreWindow(key: string): void {
  _host?.restoreWindow(key);
}

/** Maximize the window. */
export function maximizeWindow(key: string): void {
  _host?.maximizeWindow(key);
}

/** Toggle maximize/restore on the window. */
export function toggleMaximize(key: string): void {
  _host?.toggleMaximize(key);
}

/** Close the window (triggers its onBeforeClose guard). */
export function closeWindow(key: string): void {
  _host?.closeWindow(key);
}

/**
 * Clear window activation so no window is focused — e.g. a click on the empty
 * desktop background. Active windows dim to their inactive chrome (v1 parity).
 */
export function deactivateWindows(): void {
  _host?.deactivateWindows();
}

/**
 * Request attention on a window — sets the attention flag so the taskbar
 * task-button pulses. Skipped when the window is already active and visible
 * (v1 window-actions.js:197 parity). Cleared automatically when the window
 * is activated (bringToFront / activate path).
 */
export function requestAttention(key: string): void {
  _host?.requestAttention(key);
}

// ── Pin-to-taskbar helpers ────────────────────────────────────────────────────

/** Check whether a VFS target path is currently pinned to the Quick Launch strip. */
export function isPinnedToTaskbar(targetPath: string): Promise<boolean> {
  return _host?.isPinnedToTaskbar(targetPath) ?? Promise.resolve(false);
}

/** Find the pin path for the first alias that resolves to targetPath. */
export function findPinByTarget(targetPath: string): Promise<string | null> {
  return _host?.findPinByTarget(targetPath) ?? Promise.resolve(null);
}

/** Pin a launchable entry to the Quick Launch strip. */
export function pinToTaskbar(spec: { name?: string; label?: string; target?: string; icon?: string }): Promise<void> {
  return _host?.pinToTaskbar(spec) ?? Promise.resolve();
}

/** Remove a pin by its alias path. */
export function unpinFromTaskbar(pinPath: string): Promise<void> {
  return _host?.unpinFromTaskbar(pinPath) ?? Promise.resolve();
}

// ── Start menu toggle seam ────────────────────────────────────────────────────

/**
 * Toggle the Start menu open/closed. The host routes this through
 * boot.ts (toggleStartMenuImpl) so the Start button and the
 * Meta-tap / Ctrl+Esc shortcuts all share one toggle path.
 */
export function toggleStartMenu(): void {
  _host?.toggleStartMenu();
}

/** Returns true while the Start menu is visible. */
export function isStartMenuOpen(): boolean {
  return _host?.isStartMenuOpen() ?? false;
}

/**
 * Subscribe to Start menu open/close changes.
 * The callback receives the new open state (true = open, false = closed).
 * Returns a cancel function.
 */
export function onStartMenuChange(cb: (open: boolean) => void): () => void {
  return _host?.onStartMenuChange(cb) ?? (() => {});
}
