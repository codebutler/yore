// Host-side NixOS profile inspection, generation rollback, and worker-side
// subtree purge for 9P2000.L guest roots (#2562).
//
// Operates through `ninep-root-worker` so reads and mutations always observe
// fresh durable OPFS + `yore-files` IndexedDB state (including entries written
// by a previous 9P root worker within the same page session).

import { ENGINE_ABI } from "../../../../vendor/linux-wasm/runtime/index.ts";
import {
  createNinePPortFs,
  type NinePPortFs,
} from "../../../platform/vendors/unkernel/ninep-port-fs.ts";
import type { BootMirrorManifest } from "./linux-store.ts";
import type { NixWasmMode } from "./mode.ts";
import { createNinePRootClient, type NinePRootClientOptions } from "./ninep-root-client.ts";
import { startNinePRootSession } from "./ninep-root-session.ts";

const SYSTEM_GEN_LINK_RE = /^system-([1-9][0-9]*)-link$/;
const PROFILES_DIR = "/nix/var/nix/profiles";
const SYSTEM_LINK_PATH = `${PROFILES_DIR}/system`;

export interface NinePRootProfileOptions {
  readonly perArchStore?: boolean;
  readonly startSession?: typeof startNinePRootSession;
}

export interface NinePRootProfileSnapshot {
  readonly mode: NixWasmMode;
  readonly seeded: boolean;
  readonly generation: number | null;
  readonly system: string | null;
  readonly generations: number[];
  readonly nixStoreEntries: number;
}

function parseGenerationLink(target: string): number | null {
  const match = SYSTEM_GEN_LINK_RE.exec(target.trim());
  if (!match?.[1]) return null;
  const gen = Number(match[1]);
  return Number.isSafeInteger(gen) && gen >= 1 ? gen : null;
}

/** Read the durable 9P root profile & seed state for a `nix-wasm` mode. */
export async function readNinePRootProfile(
  mode: NixWasmMode,
  options: NinePRootProfileOptions = {},
): Promise<NinePRootProfileSnapshot> {
  const startSession = options.startSession ?? startNinePRootSession;
  const session = await startSession({
    engine: mode,
    perArchStore: options.perArchStore,
  });
  const rootFs = createNinePPortFs(session.rootChannel.port, {
    aname: "/",
    cacheMode: "none",
    readOnly: true,
  });
  const nixFs = createNinePPortFs(session.nixStoreChannel.port, {
    aname: "/",
    cacheMode: "loose",
    readOnly: true,
  });
  try {
    const seeded = Boolean(await rootFs.getattr("/.yore-ninep-seeded").catch(() => null));
    let generation: number | null = null;
    let system: string | null = null;
    const generations: number[] = [];
    const profileEntries = await rootFs.readdir(PROFILES_DIR).catch(() => []);
    for (const entry of profileEntries) {
      const gen = parseGenerationLink(entry.name);
      if (gen !== null) generations.push(gen);
    }
    generations.sort((a, b) => a - b);

    const sysTarget = await rootFs.readlink(SYSTEM_LINK_PATH).catch(() => null);
    if (sysTarget) {
      const gen = parseGenerationLink(sysTarget);
      if (gen !== null) {
        generation = gen;
        const resolved = await rootFs.readlink(`${PROFILES_DIR}/${sysTarget}`).catch(() => null);
        if (resolved && resolved.startsWith("/nix/store/")) {
          system = resolved;
        }
      } else if (sysTarget.startsWith("/nix/store/")) {
        system = sysTarget;
      }
    }

    const nixEntries = await nixFs.readdir("/").catch(() => []);
    return {
      mode,
      seeded,
      generation,
      system,
      generations,
      nixStoreEntries: nixEntries.length,
    };
  } finally {
    await rootFs.close().catch(() => undefined);
    await nixFs.close().catch(() => undefined);
    await session.dispose().catch(() => undefined);
  }
}

/** The name of a store path in the store. */
export function storeEntry(storePath: string): string {
  return storePath.slice(storePath.lastIndexOf("/") + 1);
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** Whether a path is there; rejects when that cannot be told. */
async function isThere(look: Promise<unknown>): Promise<boolean> {
  try {
    await look;
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

/** In a root whose first system has not come up yet: the guest links the
 *  profile before it knows whether the system starts. */
const FIRST_START_PATH = "/.yore-first-start";
/** The generation a guest links on its first start. */
const FIRST_LINK = "system-1-link";
/** A link that a system makes as it starts, and that a login shell follows
 *  (`NinePRootServerStats.shells`). */
const SHELL_PROFILE_PATH = "/etc/profile";

/** Whether a root has a system that has come up at least once. One that cannot
 *  be read counts as having one: it is left to its guest. */
export async function hasSystemProfile(root: NinePPortFs): Promise<boolean> {
  try {
    if (!(await isThere(root.readlink(SYSTEM_LINK_PATH)))) return false;
    if (!(await isThere(root.getattr(FIRST_START_PATH)))) return true;
    // Only a running system links another generation.
    return (await root.readlink(SYSTEM_LINK_PATH)) !== FIRST_LINK;
  } catch {
    return true;
  }
}

/** Marks a root before its first start, and lets the guest choose the system
 *  anew when an earlier first start linked one. The shell's profile goes too:
 *  a guest that finds no system looks at it, which is not a system that is up.
 *  A plain file there is the user's and stays. Rejects, with nothing removed,
 *  when the mark cannot be read. */
export async function beginFirstStart(root: NinePPortFs): Promise<void> {
  if (await isThere(root.getattr(FIRST_START_PATH))) {
    for (const link of [SYSTEM_LINK_PATH, `${PROFILES_DIR}/${FIRST_LINK}`]) {
      if (await isThere(root.readlink(link))) await root.remove(link, false);
    }
    const profile = await root.getattr(SHELL_PROFILE_PATH).catch((error: unknown) => {
      if (isMissing(error)) return null;
      throw error;
    });
    if (profile?.type === "symlink") await root.remove(SHELL_PROFILE_PATH, false);
    return;
  }
  await (await root.create(FIRST_START_PATH, 0o644)).close();
}

export async function endFirstStart(root: NinePPortFs): Promise<void> {
  if (await isThere(root.getattr(FIRST_START_PATH))) await root.remove(FIRST_START_PATH, false);
}

/** Whether this computer has a system for `mode`: one its root starts, or
 *  `system` itself in the store. Fetches nothing. */
export async function hasNinePRootSystem(
  mode: NixWasmMode,
  system: string,
  options: NinePRootProfileOptions = {},
): Promise<boolean> {
  const startSession = options.startSession ?? startNinePRootSession;
  const session = await startSession({ engine: mode, perArchStore: options.perArchStore });
  const root = createNinePPortFs(session.rootChannel.port, { aname: "/", readOnly: true });
  const store = createNinePPortFs(session.nixStoreChannel.port, { aname: "/", readOnly: true });
  try {
    if (await hasSystemProfile(root)) return true;
    await store.getattr(`/${storeEntry(system)}`);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  } finally {
    await root.close().catch(() => undefined);
    await store.close().catch(() => undefined);
    await session.dispose().catch(() => undefined);
  }
}

/** Read a UTF-8 file from an engine's 9P root (or `null` if absent). */
export async function readNinePRootFileText(
  mode: NixWasmMode,
  guestPath: string,
  options: NinePRootProfileOptions = {},
): Promise<string | null> {
  const startSession = options.startSession ?? startNinePRootSession;
  const session = await startSession({
    engine: mode,
    perArchStore: options.perArchStore,
  });
  const rootFs = createNinePPortFs(session.rootChannel.port, {
    aname: "/",
    cacheMode: "none",
    readOnly: true,
  });
  try {
    const attr = await rootFs.getattr(guestPath).catch(() => null);
    if (!attr || attr.type !== "file") return null;
    const size = attr.size ?? 0;
    const file = await rootFs.open(guestPath, {
      read: true,
      write: false,
      truncate: false,
      append: false,
    });
    try {
      const chunks: Uint8Array[] = [];
      let offset = 0;
      while (offset < size) {
        const chunk = await file.read(offset, Math.min(64 * 1024, size - offset));
        if (chunk.byteLength === 0) break;
        chunks.push(chunk);
        offset += chunk.byteLength;
      }
      const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
      const out = new Uint8Array(total);
      let at = 0;
      for (const chunk of chunks) {
        out.set(chunk, at);
        at += chunk.byteLength;
      }
      return new TextDecoder().decode(out);
    } finally {
      await file.close().catch(() => undefined);
    }
  } finally {
    await rootFs.close().catch(() => undefined);
    await session.dispose().catch(() => undefined);
  }
}

/** Roll back `/nix/var/nix/profiles/system` inside a 9P-rooted `nix-wasm` guest
 *  to the newest earlier `system-N-link` pointing to `/nix/store/...`. */
export async function rollbackNinePRootGeneration(
  mode: NixWasmMode,
  options: NinePRootProfileOptions & { readonly kernelAbi?: number } = {},
): Promise<BootMirrorManifest & { generation: number }> {
  const startSession = options.startSession ?? startNinePRootSession;
  const session = await startSession({
    engine: mode,
    perArchStore: options.perArchStore,
  });
  const rootFs = createNinePPortFs(session.rootChannel.port, {
    aname: "/",
    cacheMode: "none",
    readOnly: false,
  });
  try {
    const currentTarget = await rootFs.readlink(SYSTEM_LINK_PATH).catch(() => null);
    const currentGeneration = currentTarget ? parseGenerationLink(currentTarget) : null;
    if (currentGeneration === null) {
      throw new Error("The current Linux system has no generation metadata.");
    }
    const entries = await rootFs.readdir(PROFILES_DIR).catch(() => []);
    const candidates = entries
      .map((entry) => parseGenerationLink(entry.name))
      .filter((gen): gen is number => gen !== null && gen < currentGeneration)
      .sort((a, b) => b - a);

    for (const generation of candidates) {
      const linkName = `system-${String(generation)}-link`;
      const target = await rootFs.readlink(`${PROFILES_DIR}/${linkName}`).catch(() => null);
      if (!target || !target.startsWith("/nix/store/")) continue;
      const tmpPath = `${PROFILES_DIR}/.system.rollback.tmp`;
      await rootFs.remove(tmpPath, false).catch(() => undefined);
      await rootFs.symlink(tmpPath, linkName);
      await rootFs.rename(tmpPath, SYSTEM_LINK_PATH);
      return {
        generation,
        system: target,
        mode,
        kernelAbi: options.kernelAbi ?? ENGINE_ABI,
      };
    }
    throw new Error("No earlier compatible Linux generation is available.");
  } finally {
    await rootFs.close().catch(() => undefined);
    await session.dispose().catch(() => undefined);
  }
}

/** Purge a subpath inside `appDataFolder("linux")` directly via the 9P root
 *  worker so OPFS and `yore-files` IndexedDB rows written by previous worker
 *  sessions are cleanly removed even without a page reload. */
export async function purgeNinePRootSubtree(options: {
  readonly subPath: string;
  readonly deleteRoot?: boolean;
  readonly preserveNames?: readonly string[];
  readonly rootSubPath?: string;
  readonly createClient?: (
    opts: NinePRootClientOptions,
  ) => ReturnType<typeof createNinePRootClient>;
}): Promise<void> {
  const client = options.createClient
    ? options.createClient({ rootSubPath: options.rootSubPath })
    : createNinePRootClient({ rootSubPath: options.rootSubPath });
  try {
    await client.init();
    await client.purge({
      subPath: options.subPath,
      deleteRoot: options.deleteRoot,
      preserveNames: options.preserveNames,
    });
  } finally {
    await client.dispose().catch(() => undefined);
  }
}
