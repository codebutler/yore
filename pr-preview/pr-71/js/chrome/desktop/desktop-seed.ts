// Default /Home/Desktop seed — port of v1 system-defaults.seedDesktop, version-
// gated. v2 vfs.init() only creates an empty /Home/Desktop, so this writes the
// default entries (Home alias + the codebutler.com / GitHub link shortcuts).
// PC / Network / Trash need no seed (DOM-only built-ins).
//
// Uses pc-os/vfs + pc-os/storage (the compartment facades), NOT host vfs or
// localStorage directly.
import {
  write,
  mkAlias,
  list,
  stat,
  patch,
  remove,
} from "pc-os/vfs";
import { getJson as storageGet, setJson as storageSet } from "pc-os/storage";

const DESKTOP_SEED_VERSION = 24; // Amp/Buzz/Butler omitted (unbuilt apps)
const DESKTOP_SEED_VERSION_KEY = "desktop-seed-version";

interface SeedItem {
  kind: "alias" | "shortcut";
  name: string;
  target: string;
  icon: string;
  ordinal: number;
}

// Home as an alias; codebutler.com / GitHub as link shortcuts.
//
// RE-ADD SEAM: when Amp, Buzz, or Butler land in the registry, restore their
// alias entries here (ordinals 2-4) and bump DESKTOP_SEED_VERSION again.
const DESKTOP_ITEMS: SeedItem[] = [
  { kind: "alias", name: "Home", target: "/Home", icon: "px-home", ordinal: 1 },
  { kind: "shortcut", name: "codebutler.com", target: "https://codebutler.com", icon: "px-globe", ordinal: 5 },
  { kind: "shortcut", name: "GitHub", target: "https://github.com/codebutler/pc", icon: "px-github", ordinal: 6 },
];

interface SeedEntry {
  path: string;
}

interface SeedStat {
  type?: string;
  icon?: string;
  target?: string;
}

function strField(rec: SeedStat, key: "type" | "icon" | "target"): string | undefined {
  const v = rec[key];
  return typeof v === "string" ? v : undefined;
}

/** Seed the default /Home/Desktop entries. No-op once the stored version matches. */
export async function seedDesktop(): Promise<void> {
  let stored = 0;
  try {
    const raw = storageGet<number>(DESKTOP_SEED_VERSION_KEY);
    stored = typeof raw === "number" ? raw : 0;
  } catch {
    /* storage miss — re-seed harmlessly */
  }
  if (stored === DESKTOP_SEED_VERSION) return;

  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const existing = (await list("/Home/Desktop").catch((err: unknown) => {
      console.error("[desktop] vfs.list failed for /Home/Desktop (seed):", err);
      return [];
    })) as SeedEntry[];
    for (const e of existing) await Promise.resolve(remove(e.path)).catch(() => {});
    for (const item of DESKTOP_ITEMS) {
      const path = `/Home/Desktop/${item.name}`;
      const meta = { ordinal: item.ordinal, icon: item.icon };
      if (item.kind === "shortcut") {
        await write(path, { type: "shortcut", target: item.target, ...meta });
      } else {
        await mkAlias(path, item.target, meta);
      }
    }
  } catch (err) {
    console.warn("[desktop] seed failed:", err);
    return;
  }
  try {
    storageSet(DESKTOP_SEED_VERSION_KEY, DESKTOP_SEED_VERSION);
  } catch {
    /* ignore */
  }
}

/**
 * Reconcile seeded entries on every boot: if a seed item still exists at its
 * seed path, patch icon/target to match the current seed — so an icon/target
 * swap in DESKTOP_ITEMS propagates WITHOUT a version bump and WITHOUT wiping
 * user-repositioned icons. Entries the user deleted or renamed no longer exist
 * at the seed path, so "moved to Trash" is never resurrected. Position (x/y) is
 * never touched. Runs after seedDesktop().
 */
export async function reconcileDesktop(): Promise<void> {
  for (const item of DESKTOP_ITEMS) {
    const path = `/Home/Desktop/${item.name}`;
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const entry = (await stat(path).catch(() => null)) as SeedStat | null;
    if (!entry) continue;
    const expectedType = item.kind === "shortcut" ? "shortcut" : "alias";
    if (strField(entry, "type") !== expectedType) continue;
    const patches: { icon?: string; target?: string } = {};
    if (strField(entry, "icon") !== item.icon) patches.icon = item.icon;
    if (strField(entry, "target") !== item.target) patches.target = item.target;
    if (Object.keys(patches).length === 0) continue;
    try {
      await patch(path, patches);
    } catch (err) {
      console.warn("[desktop] reconcile failed:", path, err);
    }
  }
}
