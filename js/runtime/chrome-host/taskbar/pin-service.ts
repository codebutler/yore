// Quick-launch pin service — host-realm VFS helpers for pinning/unpinning apps.
// Called by boot.ts to implement the pc-os/apps pin-to-taskbar surface.
// Mirrors the v1 quick-launch.js pin API, without the DOM rendering logic
// (which is now in the chrome/taskbar compartment).
import {
  list as vfsList,
  remove as vfsRemove,
  mkAlias as vfsMkAlias,
  resolveAlias,
} from "/legacy/vfs/index.js";

export const PIN_DIR = "/Home/Library/Launcher";

interface PinEntry {
  path: string;
  name?: string;
  label?: string;
  type?: string;
  target?: string;
  icon?: string;
  ordinal?: number;
}

async function listPins(): Promise<PinEntry[]> {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  return (await vfsList(PIN_DIR).catch(() => [])) as PinEntry[];
}

/**
 * Check whether any pin inside /Home/Library/Launcher already resolves to
 * the given target path.
 */
export async function isPinned(targetPath: string): Promise<boolean> {
  if (!targetPath) return false;
  const entries = await listPins();
  for (const e of entries) {
    if (e.type !== "alias") continue;
    if (e.target === targetPath) return true;
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions
      const resolved = await resolveAlias(e.path) as PinEntry | null;
      if (resolved?.path === targetPath) return true;
    } catch {
      // broken — ignore
    }
  }
  return false;
}

/**
 * Find the pin path for the first alias that resolves to targetPath.
 */
export async function findPinByTarget(targetPath: string): Promise<string | null> {
  if (!targetPath) return null;
  const entries = await listPins();
  for (const e of entries) {
    if (e.type !== "alias") continue;
    if (e.target === targetPath) return e.path;
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions
      const resolved = await resolveAlias(e.path) as PinEntry | null;
      if (resolved?.path === targetPath) return e.path;
    } catch {
      // broken — ignore
    }
  }
  return null;
}

/**
 * Pin a launchable entry to /Home/Library/Launcher.
 */
export async function pinToQuickLaunch(spec: {
  name?: string;
  label?: string;
  path?: string;
  target?: string;
  icon?: string;
}): Promise<void> {
  const target = spec.target ?? spec.path;
  if (!target) return;
  const baseName = (spec.name ?? spec.label ?? "Pin").replace(/\.(app|wp|sav)$/, "");
  const entries = await listPins();
  const names = new Set(entries.map((e) => e.name ?? ""));
  let name = baseName;
  let n = 2;
  while (names.has(name)) {
    name = baseName + " " + n;
    n++;
  }
  const maxOrd = entries.reduce((m, e) => Math.max(m, e.ordinal ?? 0), 0);
  const icon = spec.icon ?? null;
  await vfsMkAlias(PIN_DIR + "/" + name, target, {
    ordinal: maxOrd + 100,
    ...(icon ? { icon } : {}),
  });
}

/**
 * Remove a pin by its alias path inside /Home/Library/Launcher.
 */
export async function unpinFromQuickLaunch(pinPath: string): Promise<void> {
  await vfsRemove(pinPath);
}
