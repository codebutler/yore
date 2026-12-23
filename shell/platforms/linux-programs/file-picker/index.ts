// The file picker for other programs. It has no window of its own: each
// request (scripting.ts) is one dialog.
import { alertDialog, confirmDialog } from "../../../../sdk/system/dialog.ts";
import {
  openFileDialog,
  openFilesDialog,
  openFolderDialog,
} from "../../../../sdk/system/dialog.ts";
import { saveFileDialog, type FileFilter } from "../../../../sdk/system/dialog.ts";
import { quitApp } from "../../../../sdk/system/apps.ts";
import { stat } from "../../../../sdk/system/files.ts";

export interface PickRequest {
  /** What `cancel` names it by. */
  readonly id: string;
  readonly mode: "file" | "files" | "folder" | "save";
  readonly title?: string | undefined;
  readonly okLabel?: string | undefined;
  readonly folder?: string | undefined;
  /** The name a file is saved under, until the user says otherwise. */
  readonly name?: string | undefined;
  readonly filters?: readonly FileFilter[] | undefined;
}

export function create() {
  const open = new Map<string, AbortController>();
  /** Cancelled before they were asked: the two calls may cross. */
  const cancelled = new Set<string>();

  async function pick(request: PickRequest, signal: AbortSignal): Promise<string[] | null> {
    const { mode, title, okLabel, folder, name, filters } = request;
    const base = {
      signal,
      ...(title ? { title } : {}),
      ...(okLabel ? { okLabel } : {}),
      ...(folder ? { folder } : {}),
    };
    const one = (path: string | null) => (path === null ? null : [path]);
    if (mode === "folder") return one(await openFolderDialog(base));
    if (mode === "file")
      return one(await openFileDialog({ ...base, ...(filters ? { filters } : {}) }));
    if (mode === "files") return openFilesDialog({ ...base, ...(filters ? { filters } : {}) });
    let suggested = name;
    let start = folder;
    for (;;) {
      const path = await saveFileDialog({
        ...base,
        ...(start ? { folder: start } : {}),
        ...(suggested ? { name: suggested } : {}),
      });
      if (path === null) return null;
      const there = await stat(path);
      if (!there) return [path];
      const slash = path.lastIndexOf("/");
      start = path.slice(0, slash) || "/";
      suggested = path.slice(slash + 1);
      if (there.type === "folder") {
        await alertDialog(`“${suggested}” is a folder. Pick another name.`, { signal });
        continue;
      }
      // The program that asked writes over it without another word.
      if (
        await confirmDialog(`“${suggested}” already exists. Replace it?`, {
          okLabel: "Replace",
          signal,
        })
      )
        return [path];
    }
  }

  return {
    // Started by hand there is nobody to pick for.
    show() {
      void quitApp("file-picker");
    },
    hide() {},
    isVisible: () => open.size > 0,
    onQuit() {
      for (const each of open.values()) each.abort();
      open.clear();
    },
    async choose(request: PickRequest): Promise<string[] | null> {
      if (cancelled.delete(request.id)) return null;
      const ended = new AbortController();
      open.get(request.id)?.abort();
      open.set(request.id, ended);
      // A withdrawn dialog never answers.
      const withdrawn = new Promise<null>((resolve) => {
        ended.signal.addEventListener("abort", () => {
          resolve(null);
        });
      });
      try {
        return await Promise.race([pick(request, ended.signal), withdrawn]);
      } finally {
        if (open.get(request.id) === ended) open.delete(request.id);
      }
    },
    cancel(id: string) {
      const asked = open.get(id);
      if (asked) asked.abort();
      else cancelled.add(id);
    },
  };
}
