// launch-setup.ts — put a catalog program's installation in place before it
// starts: the registry and INI values its installer would have written, its
// process environment, and the files the engine mounts itself (aliases at
// several guest paths, images it decodes). Generic: every value comes from
// the catalog entry (apps/berrrywine/catalog.ts), never from which program it is.
//
// Pure over injected engine surfaces, so it is bun-tested without the
// vendored runtime (launch-setup.test.ts).

import type { BootSibling, WineLaunchSetup } from "./protocol.ts";

/** storage.js's `window.StorageImports` — the guest registry/INI store. */
export interface InstallerStore {
  setRegValue(keyPath: string, valueName: string, type: number, data: unknown): void;
  setIniValue(fileName: string, section: string, key: string, value: unknown): void;
  importStore(store: Record<string, string>): void;
}

/** One `WineAssembly.loadFiles` item: the engine's own mount path, with the
 *  bytes supplied up front (`retained`) instead of fetched. */
export interface MountItem {
  url: string;
  vfsPaths: string[];
  decodeImage?: boolean;
}

export interface MountRequest {
  items: MountItem[];
  retained: Map<string, Uint8Array>;
}

/** Registry and INI state, applied before the program's first instruction. */
export function applyInstallerState(store: InstallerStore, setup: WineLaunchSetup): void {
  if (setup.registryStore) store.importStore(setup.registryStore);
  for (const r of setup.registry ?? []) store.setRegValue(r.keyPath, r.valueName, r.type, r.data);
  for (const e of setup.ini ?? []) store.setIniValue(e.fileName, e.section, e.key, e.value);
}

/** The loadFiles request for the mounts whose bytes arrived as siblings. A
 *  mount whose file did not (skipped as too large) is left out: the program
 *  still finds it at its own c:\ path if it was imported at all. */
export function mountRequest(
  setup: WineLaunchSetup,
  siblings: readonly BootSibling[],
): MountRequest | null {
  const mounts = setup.mounts ?? [];
  if (!mounts.length) return null;
  const byRel = new Map(siblings.map((s) => [s.relPath.toLowerCase(), s.bytes]));
  const items: MountItem[] = [];
  const retained = new Map<string, Uint8Array>();
  for (const m of mounts) {
    const bytes = byRel.get(m.rel.toLowerCase());
    if (!bytes) continue;
    // The url is the key loadFiles looks the bytes up by; its basename is
    // also how the engine recognises a font to install, so keep the name.
    const url = m.rel;
    retained.set(url, bytes);
    items.push({
      url,
      vfsPaths: m.guestPaths,
      ...(m.decodeImage ? { decodeImage: true } : {}),
    });
  }
  return items.length ? { items, retained } : null;
}
