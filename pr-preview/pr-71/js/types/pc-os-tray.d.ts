// Ambient type for the `pc-os/tray` specifier — the COMPARTMENT-facing tray
// surface shared by both privileged chrome (the raw registry, elevated map) and
// unprivileged apps (the per-app namespaced instance from createAppTray, base
// map). Both bind a value providing exactly these members at runtime, so one
// declaration types both seams.
//
// Excludes `setTrayHost` + `finishTrayBootstrap` (boot-only — boot.ts imports
// those from the direct "/js/runtime/capabilities/tray.ts" path, never the
// compartment specifier), so no compartment can rebind the host or drive
// bootstrap. Mirrors the per-app subset createAppTray actually implements; the
// chrome raw module is a structural superset, so it satisfies this too.
//
// (Like pc-os/storage, the specifier binds an instance, not the module's factory,
// so it needs this dedicated ambient declaration + a tsconfig paths entry.)

export interface TrayIconSpec {
  readonly id: string;
  readonly icon: string;
  readonly tooltip?: string;
  readonly attention?: boolean;
  readonly playing?: boolean;
  readonly styleVars?: Readonly<Record<string, string>>;
}
export interface TrayContextMenuItem {
  readonly label: string;
  readonly onSelect: () => void;
}
export interface TrayIconRegistration extends TrayIconSpec {
  readonly onClick?: () => void;
  readonly contextMenu?: readonly TrayContextMenuItem[];
}

export function addTrayIcon(spec: TrayIconRegistration): void;
export function updateTrayIcon(id: string, patch: Partial<TrayIconRegistration>): void;
export function removeTrayIcon(id: string): void;
export function hasTrayIcon(id: string): boolean;
export function flashActivity(id: string): void;
export function setStyleVars(id: string, vars: Record<string, string>): void;
export function trayIcons(): TrayIconSpec[];
export function onTrayChange(cb: () => void): () => void;
export function getTrayCallbacks(id: string): { onClick?: () => void; contextMenu?: readonly TrayContextMenuItem[] };
