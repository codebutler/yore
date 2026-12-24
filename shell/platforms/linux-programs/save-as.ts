// Asking where a file is saved, for programs that write over whatever is
// there: a file that is there is asked about.
import {
  alertDialog,
  confirmDialog,
  saveFileDialog,
  type SaveFileOptions,
} from "../../../sdk/system/dialog.ts";
import { stat } from "../../../sdk/system/files.ts";

/** The name of a PDF of the document `title`. */
export const pdfName = (title: string): string =>
  `${
    title
      .replace(/\p{Cc}/gu, "")
      .replaceAll("/", "-")
      .replace(/^\.+/, "")
      .trim() || "Printed"
  }.pdf`;

/** The path to save at, or null when the user calls it off. */
export async function askWhereToSave(options: SaveFileOptions): Promise<string | null> {
  const over = {
    ...(options.parent ? { parent: options.parent } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  };
  let { name, folder } = options;
  for (;;) {
    const path = await saveFileDialog({
      ...options,
      ...(folder ? { folder } : {}),
      ...(name ? { name } : {}),
    });
    if (path === null) return null;
    const there = await stat(path);
    if (!there) return path;
    const slash = path.lastIndexOf("/");
    folder = path.slice(0, slash) || "/";
    name = path.slice(slash + 1);
    if (there.type === "folder")
      await alertDialog(`“${name}” is a folder. Pick another name.`, over);
    else if (
      await confirmDialog(`“${name}” already exists. Replace it?`, {
        okLabel: "Replace",
        destructive: true,
        ...over,
      })
    )
      return path;
  }
}
