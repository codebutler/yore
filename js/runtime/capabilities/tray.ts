// pc-os/tray — inert tray-icon registry cap for privileged chrome compartments.
//
// Apps (and boot) push icon specs host-side; the taskbar chrome subscribes and
// renders them. All values crossing the seam are plain data — no DOM object,
// HTMLElement, or host-realm type is named in any exported signature.
//
// HOST REALM: this file is a host-realm facade (js/runtime/capabilities/**).
// The host impl is bound at boot via setTrayHost() before any chrome runs.
// Compartment code imports this as "pc-os/tray" (in elevatedCaps).
//
// INERT CONTRACT — everything that crosses:
//   TrayIconSpec  — frozen plain-data icon record (id/icon/tooltip/attention/playing)
//   trayIcons()   — snapshot TrayIconSpec[] (frozen)
//   onTrayChange(cb) → cancel — subscribes; cb receives nothing (pull from trayIcons())
//   flashActivity(id) — trigger a network-activity brightness pop on a named icon
//   setStyleVars(id, vars) — set CSS custom-property values on a named icon
//
// Boot registers the always-present volume + network entries; apps push to the
// host registry via addTrayIcon/updateTrayIcon/removeTrayIcon (host-realm only).
// The compartment reads icon state via trayIcons() + onTrayChange().

/** Inert tray icon spec — plain frozen data, no DOM. */
export interface TrayIconSpec {
  readonly id: string;
  /** px-class icon name (e.g. "px-volume-3"). */
  readonly icon: string;
  /** Tooltip label + aria-label. */
  readonly tooltip?: string;
  /** When true, shows the pulsing red attention dot. */
  readonly attention?: boolean;
  /** When true, shows the animated EQ-bar overlay (replaces the glyph). */
  readonly playing?: boolean;
  /** CSS custom-property overrides (e.g. {"--eq-1":"0.9"}). */
  readonly styleVars?: Readonly<Record<string, string>>;
}

/** Host-realm context menu item (label-only; no host function escapes). */
export interface TrayContextMenuItem {
  readonly label: string;
  readonly onSelect: () => void;
}

/** Full registration including host callbacks (stays host-side). */
export interface TrayIconRegistration extends TrayIconSpec {
  readonly onClick?: () => void;
  readonly contextMenu?: readonly TrayContextMenuItem[];
}

/** Host implementation — bound once by boot. */
export interface TrayHostImpl {
  add(spec: TrayIconRegistration): void;
  update(id: string, patch: Partial<TrayIconRegistration>): void;
  remove(id: string): void;
  has(id: string): boolean;
  setStyleVars(id: string, vars: Record<string, string>): void;
  flashActivity(id: string): void;
  /** Returns frozen inert snapshots (no callbacks). */
  list(): TrayIconSpec[];
  /** Subscribe to registry changes. Returns cancel. */
  subscribe(cb: () => void): () => void;
  /** Get callbacks for a registered icon (for click + contextmenu). */
  getCallbacks(id: string): { onClick?: () => void; contextMenu?: readonly TrayContextMenuItem[] };
  /** Suppress enter-transition on boot-time additions. */
  finishBootstrap(): void;
}

let _host: TrayHostImpl | null = null;

/** Wire the host implementation (called once by boot.ts). */
export function setTrayHost(impl: TrayHostImpl): void {
  _host = impl;
}

// ── Capability surface (compartment imports these) ────────────────────────────

/** Returns a frozen snapshot of all registered tray icons (no callbacks). */
export function trayIcons(): TrayIconSpec[] {
  return _host?.list() ?? [];
}

/**
 * Subscribe to tray registry changes. The callback receives no arguments;
 * callers pull fresh state from trayIcons() after each notification.
 * Returns a cancel function.
 */
export function onTrayChange(cb: () => void): () => void {
  return _host?.subscribe(cb) ?? (() => {});
}

/**
 * Trigger a brief brightness pop on a tray icon (network-activity flash).
 * The host implementation applies a CSS animation restart to the icon glyph.
 */
export function flashActivity(id: string): void {
  _host?.flashActivity(id);
}

/**
 * Set CSS custom-property values on a tray icon element
 * (e.g. {"--eq-1": "0.9"} for EQ-bar heights on the Amp icon).
 */
export function setStyleVars(id: string, vars: Record<string, string>): void {
  _host?.setStyleVars(id, vars);
}

// ── Host-only helpers for boot/apps to call ───────────────────────────────────

/** Add a tray icon from host realm (boot, app services). */
export function addTrayIcon(spec: TrayIconRegistration): void {
  _host?.add(spec);
}

/** Update a tray icon from host realm. */
export function updateTrayIcon(id: string, patch: Partial<TrayIconRegistration>): void {
  _host?.update(id, patch);
}

/** Remove a tray icon from host realm. */
export function removeTrayIcon(id: string): void {
  _host?.remove(id);
}

/** Check whether a tray icon is registered. */
export function hasTrayIcon(id: string): boolean {
  return _host?.has(id) ?? false;
}

/** Get host-side callbacks for a tray icon (click + contextMenu). */
export function getTrayCallbacks(id: string): { onClick?: () => void; contextMenu?: readonly TrayContextMenuItem[] } {
  return _host?.getCallbacks(id) ?? {};
}

/** Mark bootstrap as complete so subsequent adds animate. */
export function finishTrayBootstrap(): void {
  _host?.finishBootstrap();
}

// ── Per-app tray facade (the UNPRIVILEGED app cap, base module map) ────────────
//
// The raw functions above are chrome/host privilege: any id, enumerate ALL icons,
// rebind the host. An unprivileged APP gets THIS instead — every id is namespaced
// `${appId}:${id}` at the boundary, so an app can only add/update/remove/flash its
// OWN icons (never chrome's volume/network, never another app's), trayIcons()
// returns only its own, and there is no setTrayHost (the host stays unforgeable).
// The namespace is bound at load by buildModuleMap (appId is not app-supplied), so
// it is not escapable from compartment code. Same shape as createStorage(appId).

/** The per-app tray surface (everything an app may touch — no setTrayHost). */
export interface AppTray {
  addTrayIcon(spec: TrayIconRegistration): void;
  updateTrayIcon(id: string, patch: Partial<TrayIconRegistration>): void;
  removeTrayIcon(id: string): void;
  hasTrayIcon(id: string): boolean;
  flashActivity(id: string): void;
  setStyleVars(id: string, vars: Record<string, string>): void;
  /** Only THIS app's icons (the namespace prefix is stripped from the ids). */
  trayIcons(): TrayIconSpec[];
  onTrayChange(cb: () => void): () => void;
  getTrayCallbacks(id: string): { onClick?: () => void; contextMenu?: readonly TrayContextMenuItem[] };
}

/** Build the namespaced tray facade an app compartment receives as `pc-os/tray`. */
export function createAppTray(appId: string): AppTray {
  const prefix = appId + ":";
  const ns = (id: string): string => prefix + id;
  return {
    addTrayIcon(spec: TrayIconRegistration): void {
      addTrayIcon({ ...spec, id: ns(spec.id) });
    },
    updateTrayIcon(id: string, patch: Partial<TrayIconRegistration>): void {
      // Force the namespaced id so a patch can't rename the icon out of the namespace.
      updateTrayIcon(ns(id), { ...patch, id: ns(id) });
    },
    removeTrayIcon(id: string): void {
      removeTrayIcon(ns(id));
    },
    hasTrayIcon(id: string): boolean {
      return hasTrayIcon(ns(id));
    },
    flashActivity(id: string): void {
      flashActivity(ns(id));
    },
    setStyleVars(id: string, vars: Record<string, string>): void {
      setStyleVars(ns(id), vars);
    },
    trayIcons(): TrayIconSpec[] {
      // Only this app's icons, with the namespace prefix stripped back off.
      return trayIcons().filter((i) => i.id.startsWith(prefix)).map((i) => ({ ...i, id: i.id.slice(prefix.length) }));
    },
    onTrayChange(cb: () => void): () => void {
      return onTrayChange(cb);
    },
    getTrayCallbacks(id: string): { onClick?: () => void; contextMenu?: readonly TrayContextMenuItem[] } {
      return getTrayCallbacks(ns(id));
    },
  };
}
