import { promiseFrom } from "../../../../std/promise.ts";
// sdk/lib/sh/internal/ash/desktop.js — the terminal's desktop handoff: the `desktop`
// dependency injected into the shared host-command registry
// (sdk/system/commands.js). `open` / `quit` go through the app registry (never a
// cross-app import); the `mount` / `umount` verbs go through the mounter
// catalog (sdk/system/files/internal/mounters.js) — the same dispatch the icon menu's Eject
// uses, so the shell discovers volume types instead of hard-coding them.
// v1 `open` handles app ids; path-opening is a follow-up.

import { openApp, quitApp, APPS, loadAppModule } from "../../../../system/apps.ts";

interface TerminalCommandContext {
  stdin?: { read(): Promise<Uint8Array | null> };
  stdout: { write(bytes: Uint8Array): void };
  stderr: { write(bytes: Uint8Array): void };
  signal?: AbortSignal;
  cwd?: string;
  env?: Record<string, string>;
}
import { listMounts, isEjectable, stat } from "../../../../system/files.ts";
import {
  listMounters,
  mountByType,
  mountEntry,
  ejectVolume,
  listMounterVolumes,
  type VfsFileLike,
} from "../../../../system/files/internal/mounters.ts";

export const desktop = {
  async open(target: string | number, args: string[] = [], context?: TerminalCommandContext) {
    if ((APPS as Record<string | number, unknown>)[target]) {
      const module = (await loadAppModule(target as string)) as {
        runInTerminal?: (context: TerminalCommandContext, args: string[]) => Promise<number>;
      };
      if (context && module.runInTerminal) {
        const code = await module.runInTerminal(context, args);
        if (code !== 0) throw new Error(`${String(target)} exited with status ${String(code)}`);
        return;
      }
      return openApp(target as string);
    }
    throw new Error(`${String(target)}: not an app`);
  },
  quit(target: string | number) {
    return promiseFrom(() => {
      if ((APPS as Record<string | number, unknown>)[target]) return quitApp(target as string);
      throw new Error(`${String(target)}: not running`);
    });
  },

  // ── `mount` / `umount` handoffs ────────────────────────────────────
  // Thin passthroughs to the mounter catalog; the individual mount
  // services still load lazily (the catalog holds import thunks).

  async listMounts() {
    return [
      ...listMounts().map((m) => ({ ...m, removable: isEjectable(m.path) })),
      // Volumes a mounter holds outside the mount table (a neighbor's).
      ...(await listMounterVolumes()),
    ];
  },

  // Available volume types (usage metadata for the mount command).
  listMounters() {
    return promiseFrom(() => {
      return listMounters();
    });
  },

  // Picker-style mount by type name (`mount host`). Volume path, null
  // on cancel, undefined when `type` isn't a device-style mounter.
  mountType(type: string) {
    return promiseFrom(() => {
      return mountByType(type);
    });
  },

  // Mount a file entry by absolute VFS path with whichever mounter
  // claims it → the volume's mount path.
  async mountPath(absPath: string) {
    const entry = await stat(absPath);
    if (!entry) throw new Error(`${absPath}: no such file`);
    // A folder mounts only when it is a volume (a neighbor's).
    if (entry.type === "folder" && entry.volume !== true)
      throw new Error(`${absPath}: is a folder`);
    // stat(absPath) resolved a concrete file, so `path` is present — the loose
    // FileEntry types it optional; narrow to the mounter's VfsFileLike.
    return mountEntry(entry as VfsFileLike);
  },

  // Eject a removable volume by mount path, whatever its type.
  unmount(path: string) {
    return promiseFrom(() => {
      return ejectVolume(path);
    });
  },
};
