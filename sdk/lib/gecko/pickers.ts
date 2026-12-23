// The embedding asks for a selection; Yore's standard dialogs own the UI.
// No content document or filesystem path crosses back into the guest.
import {
  colorDialog,
  dateTimeDialog,
  openFileDialog,
  openFilesDialog,
  openFolderDialog,
  alertDialog,
  confirmDialog,
} from "../../system/dialog.ts";
import { appDataFolder, list, stat } from "../../system/files.ts";
import { holdsProgramData } from "../../system/sharing/internal/reserved.ts";
import { openReadSource } from "../../system/files/internal/open-read-source.ts";
import { Color } from "../../std/color.ts";
import { resolveColorHex, type Window } from "../../gui/toolkit.ts";
import { desktopEnvironment } from "../../system/environment/internal/ui-environment.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import type {
  GeckoPickerReply,
  GeckoPickerRequest,
} from "../../platform/vendors/gecko-contract.ts";
import { closePickerSources, collectDirectoryUpload } from "./directory-upload.ts";

export async function handlePicker(
  request: GeckoPickerRequest,
  parent: Window | null,
  signal: AbortSignal,
): Promise<GeckoPickerReply> {
  const isAborted = () => signal.aborted;
  if (isAborted()) return null;
  try {
    if (request.kind === "folder-confirm") {
      const confirmed = await confirmDialog(
        `Upload the folder “${request.name}” and its contents?`,
        {
          title: "Confirm Folder Upload",
          okLabel: "Upload",
          parent,
          signal,
        },
      );
      return confirmed && !isAborted() ? { confirmed: true } : null;
    }
    if (request.kind === "color") {
      const color = await colorDialog(Color.parse(request.value), {
        title: request.title || "Choose Color",
        fixed: true,
        parent,
        signal,
      });
      return color && !isAborted()
        ? {
            value: resolveColorHex(
              color,
              parent ? widgetKernel(parent).requireEnvironment() : desktopEnvironment(),
            ),
          }
        : null;
    }
    if (request.kind === "date") {
      const value = await dateTimeDialog({ ...request, parent, signal });
      return value == null || isAborted() ? null : { value };
    }

    if (request.directory) {
      const path = await openFolderDialog({
        title: request.title || "Choose Folder",
        okLabel: request.okLabel || "Choose",
        parent,
        signal,
      });
      if (!path || isAborted()) return null;
      if (holdsProgramData(path, { appDataFolder }))
        throw new Error(`${path} holds every program's data and can't be uploaded.`);
      const entry = await stat(path);
      if (!entry || entry.type !== "folder" || !entry.name)
        throw new Error("The selected folder is unavailable.");
      const files = await collectDirectoryUpload(
        path,
        list,
        async (file) => {
          if (!file.path) throw new Error("The selected file has no path.");
          return openReadSource(file.path);
        },
        signal,
      );
      if (isAborted()) {
        await closePickerSources(files.map((file) => file.source));
        return null;
      }
      if (!files.length) throw new Error("The selected folder contains no files to upload.");
      return { directory: { name: entry.name, files } };
    }
    const options = {
      title: request.title || "Choose File",
      okLabel: request.okLabel || "Choose",
      fileAccept: request.accept,
      parent,
      signal,
    };
    const selection = request.multiple
      ? await openFilesDialog(options)
      : await openFileDialog(options).then((path) => (path ? [path] : null));
    if (!selection || isAborted()) return null;
    const files = [];
    let handedOff = false;
    try {
      for (const path of selection) {
        if (isAborted()) return null;
        const entry = await stat(path);
        const source = await openReadSource(path);
        files.push({
          name: entry?.name || path.slice(path.lastIndexOf("/") + 1),
          type: (source instanceof Blob ? source.type : "") || entry?.mime || "",
          lastModified: entry?.modifiedAt ?? 0,
          source,
        });
      }
      if (isAborted()) return null;
      handedOff = true;
      return { files };
    } finally {
      if (!handedOff) await closePickerSources(files.map((file) => file.source));
    }
  } catch (error) {
    if (!isAborted())
      await alertDialog(
        error instanceof Error ? error.message : "The selection could not be opened.",
        {
          title: "Picker Error",
          parent,
          signal,
        },
      );
    return null;
  }
}
