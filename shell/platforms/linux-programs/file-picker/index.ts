// The file picker for other programs. It has no window of its own: each
// request (scripting.ts) is one dialog.
import {
  openFileDialog,
  openFilesDialog,
  openFolderDialog,
  type FileFilter,
} from "../../../../sdk/system/dialog.ts";
import { quitApp } from "../../../../sdk/system/apps.ts";
import { createRequests } from "../requests.ts";
import { askWhereToSave } from "../save-as.ts";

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
  const requests = createRequests();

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
    const path = await askWhereToSave({ ...base, ...(name ? { name } : {}) });
    return one(path);
  }

  return {
    // Started by hand there is nobody to pick for.
    show() {
      void quitApp("file-picker");
    },
    hide() {},
    isVisible: () => requests.isAsking(),
    onQuit() {
      requests.end();
    },
    choose: (request: PickRequest) => requests.run(request.id, (signal) => pick(request, signal)),
    cancel: (id: string) => {
      requests.cancel(id);
    },
  };
}
