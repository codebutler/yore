// Archiver's dialogs around sdk/lib/archive.ts: asking for a password, and the
// "Extract Here" of the file menus (manifest `fileActions` → runFileAction),
// which opens no window. The library does the reading and the writing.

import { progressDialog, alertDialog, promptDialog } from "../../sdk/system/dialog.ts";
import { stat as vfsStat } from "../../sdk/system/files.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { openFile, type ArchiveExtraction, type ArchiveReader } from "../../sdk/lib/archive.ts";
import { archiveErrorText } from "./archive-error.ts";

const needsPassword = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENCRYPTED";

// Loop a password prompt until the archive unlocks or the user cancels.
// `parent` is the Archiver window the archive is open in, so the prompt is a
// sheet on it; "Extract Here" has no window, so it gets a centered modal.
async function promptForPassword(archive: ArchiveReader, parent: Window | null): Promise<boolean> {
  for (;;) {
    const pw = await promptDialog("This archive is password-protected. Enter password:", {
      parent,
      title: "Encrypted archive",
      okLabel: "Unlock",
    });
    if (pw == null) return false;
    try {
      await archive.unlock(pw);
      return true;
    } catch {
      await alertDialog("Wrong password — try again.", { parent, title: "Encrypted archive" });
    }
  }
}

/** `read`, asking for the password and trying again when it needs one. Fails
 *  as `read` did when the user gives none. */
export async function withPassword<T>(
  archive: ArchiveReader,
  parent: Window | null,
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (needsPassword(error) && (await promptForPassword(archive, parent))) return read();
    throw error;
  }
}

/** Extract the archive at `path` into its own folder, with a progress dialog. */
export async function extractArchiveInPlace(path: string): Promise<ArchiveExtraction | null> {
  const say = (message: string) => alertDialog(message, { title: "Extract" });
  const entry = await vfsStat(path).catch(() => null);
  if (!entry) {
    await say(`Can't find "${path}".`);
    return null;
  }
  const name = entry.name || "archive";

  let archive: ArchiveReader;
  try {
    archive = await openFile(path);
  } catch (err) {
    console.warn("[archiver] extract: open failed", err);
    await say(`Can't open "${name}" — it may be corrupt or an unsupported format.`);
    return null;
  }

  try {
    try {
      if (!(await withPassword(archive, null, () => archive.entries())).length) {
        await say(`"${name}" is empty — nothing to extract.`);
        return null;
      }
    } catch (err) {
      console.warn("[archiver] extract: list failed", err);
      await say(`Can't read the contents of "${name}".`);
      return null;
    }

    // Non-modal, with a Cancel. A tiny archive finishes before the dialog has
    // mounted, and then it never paints.
    const extract = async (): Promise<ArchiveExtraction> => {
      const prog = progressDialog({ title: "Extract", message: `Extracting “${name}”…` }, () => {
        archive.cancel();
      });
      prog.setProgress(0);
      try {
        return await archive.extractBeside(path, ({ done, total }) => {
          prog.setMessage(`Extracting “${name}”…  ${String(done)}/${String(total)}`);
          prog.setProgress(done / total);
        });
      } finally {
        prog.close();
      }
    };
    let result: ArchiveExtraction;
    try {
      result = await withPassword(archive, null, extract);
    } catch (err) {
      console.warn("[archiver] extract failed", err);
      await say(`Can't extract "${name}" — ${archiveErrorText(err, "write failed")}`);
      return null;
    }
    if (!result.cancelled && result.failed > 0 && result.extracted === 0)
      await say(`Couldn't extract "${name}".`);
    return result;
  } finally {
    archive.close();
  }
}
