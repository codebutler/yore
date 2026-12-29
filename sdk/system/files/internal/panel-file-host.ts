// Local file selection where the host's file panels are bound: the file picked
// in the Open dialog, read through the Files service.
import type { FileHost } from "../../../platform/files.ts";
import { alertDialog, openFileDialog } from "../../dialog.ts";
import { readBlob } from "../../files.ts";

async function pick(accept: string): Promise<File | null> {
  // The caller names no window, and a sheet on the front one would close the
  // sheet that asks (Chirp's profile).
  const path = await openFileDialog({ fileAccept: accept });
  if (path === null) return null;
  const bytes = await readBlob(path);
  return new File([bytes], path.slice(path.lastIndexOf("/") + 1), { type: bytes.type });
}

export const panelFileHost: FileHost = {
  pickLocalFile(accept, onFile) {
    pick(accept)
      .then((file) => {
        if (file) onFile(file);
      })
      .catch(async (error: unknown) => {
        console.error("[files] the picked file could not be read:", error);
        await alertDialog(
          `The file could not be read: ${error instanceof Error ? error.message : String(error)}`,
          { title: "Open" },
        );
      })
      .catch((error: unknown) => {
        console.error("[files] the failure could not be shown:", error);
      });
  },
};
