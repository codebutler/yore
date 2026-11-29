// Save destinations belong to the host. Gecko supplies completed content, not
// a filesystem path; an abandoned chooser never grants authority to write.
import { saveFileDialog, confirmDialog, alertDialog } from "../../system/dialog.ts";
import { stat, write } from "../../system/files.ts";
import { mimeForName } from "../../system/files/internal/mime.ts";
import type { Window } from "../../gui/toolkit.ts";
import { readLocalStorage } from "../../platform/storage.ts";
import type { GeckoSaveRequest, GeckoSaveTarget } from "../../platform/vendors/gecko-contract.ts";

export async function chooseSave(
  request: GeckoSaveRequest,
  parent: Window | null,
  signal: AbortSignal,
): Promise<GeckoSaveTarget | null> {
  const debug = (...detail: unknown[]) => {
    if (readLocalStorage("yore.gecko.saveDebug") === "1") console.debug("[gecko-save]", ...detail);
  };
  debug("choose", request.name, request.type);
  const error = async (message: string) => {
    debug("error", message);
    if (!signal.aborted) await alertDialog(message, { title: "Save Failed", parent, signal });
  };
  const isAborted = () => signal.aborted;
  if (isAborted()) return null;
  try {
    const suggested = Array.from(request.name.replace(/^.*[\\/]/, ""))
      .filter((character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127)
      .join("");
    const path = await saveFileDialog({
      name: suggested && suggested !== "." && suggested !== ".." ? suggested : "download",
      title: request.title || "Save As",
      description:
        request.type === "text/html" ? "HTML only. Images and stylesheets stay linked." : undefined,
      parent,
      signal,
    });
    if (!path || isAborted()) return null;
    const existing = await stat(path);
    if (existing?.type === "folder")
      throw new Error("A folder already uses that name. Choose a different file name.");
    if (existing) {
      if (
        !(await confirmDialog(`Replace “${String(existing.name)}”?`, {
          title: "Replace File",
          okLabel: "Replace",
          parent,
          signal,
        }))
      )
        return null;
    }
    if (isAborted()) return null;
    debug("destination selected", path);
    return {
      name: path.slice(path.lastIndexOf("/") + 1),
      async write(data) {
        if (isAborted()) return;
        // A different download or app may have created/edited this path while
        // Gecko was fetching. The earlier choice did not authorize replacing it.
        const current = await stat(path);
        if (current?.type === "folder")
          throw new Error("A folder now uses the selected file name. Save with a different name.");
        if (
          current &&
          (current.id !== existing?.id || current.modifiedAt !== existing?.modifiedAt)
        ) {
          if (
            !(await confirmDialog(`Replace “${String(current.name)}”?`, {
              title: "File Changed",
              okLabel: "Replace",
              parent,
              signal,
            }))
          )
            return;
        }
        if (isAborted()) return;
        debug("write", path, data.size);
        const mime =
          data.type && data.type !== "application/octet-stream" ? data.type : mimeForName(path);
        await write(path, {
          type: "file",
          creator: "gecko",
          blob: data.slice(0, data.size, mime),
          mime,
          size: data.size,
        });
        debug("written", path, data.size);
      },
      error,
    };
  } catch (cause) {
    await error(cause instanceof Error ? cause.message : String(cause));
    return null;
  }
}
