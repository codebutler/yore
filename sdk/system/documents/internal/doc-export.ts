import { YoreError } from "../../../std/errors.ts";
import { propertyAt } from "../../../std/record.ts";
// Shared "Export" for document-window apps (Text/Page/Slide/Sheet/Paint).
// The document commands offer it as Export (`doc.export`, after Save);
// this module owns the format catalogue, the menu shape (single
// item vs. submenu), and the save-into-VFS flow.
//
// An app opts in by adding an `exporter` to its mountWindow `document`
// config:
//
//   exporter: {
//     formats: ['pdf', 'md'],            // ids from FORMAT_META, or () => [...]
//     async build(win, formatId) {       // produce the bytes for one format
//       // 'pdf'   → return a Blob or Uint8Array
//       // 'png'   → return a PNG data: URL string
//       // others  → return a string (md/html/csv/txt)
//     },
//   }
//
// PDF is just another id here — apps list it explicitly so they control
// ordering and which extras (markdown/csv/png/…) sit alongside it. The
// heavy PDF engine (js/export-pdf.js → vendored jsPDF/html2canvas) is only
// reached through build(), which the apps dynamic-import, so it stays off
// the boot path.

import { pickPath } from "../../dialog/internal/file-picker.ts";
import { alertDialog, confirmDialog } from "../../dialog.ts";
import { folder, write as vfsWrite, stat as vfsStat, pathFor as vfsPathFor } from "../../files.ts";
import { isDraftPath } from "../model.ts";
import type { DocWin, DocumentCfg } from "../../documents.ts";
import { Menu } from "../../../gui/toolkit.ts";
import { recordFor, type ExportFormatMeta } from "./doc-export-record.ts";
import { windowSystem } from "../../../gui/internal/widgets/window.ts";

/** How often a file that is another one each time is asked about. */
const MOST_ASKED = 5;

// `record` tells the VFS writer how to store the payload:
//   'file'  → binary/opaque blob record (PDF, HTML, CSV)
//   'txt'   → editable plaintext record (Markdown, plain text)
//   'image' → image record backed by a data: URL (PNG)
const FORMAT_META: Record<string, ExportFormatMeta> = {
  mid: { label: "MIDI", ext: "mid", mime: "audio/midi", record: "file" },
  pdf: { label: "PDF", ext: "pdf", mime: "application/pdf", record: "file" },
  md: { label: "Markdown", ext: "md", mime: "text/markdown", record: "txt" },
  txt: { label: "Plain Text", ext: "txt", mime: "text/plain", record: "txt" },
  html: { label: "Web Page", ext: "html", mime: "text/html", record: "file" },
  csv: { label: "CSV", ext: "csv", mime: "text/csv", record: "file" },
  png: { label: "PNG Image", ext: "png", mime: "image/png", record: "image" },
  svg: { label: "SVG Image", ext: "svg", mime: "image/svg+xml", record: "file" },
};

function basename(p: string) {
  return p ? p.slice(p.lastIndexOf("/") + 1) : "";
}
function dirname(p: string) {
  if (!p) return "";
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}
function stripExt(name: string) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

// Current path of the document this window shows — resolved live from the
// inode so it tracks renames/moves (same approach as document-window.js).
async function currentPath(win: DocWin): Promise<string | null> {
  const id = windowSystem(win).instanceKey();
  if (typeof id !== "string" || id.length === 0) return null;
  try {
    return await vfsPathFor(id);
  } catch {
    return null;
  }
}

/** An export format's name ("Plain Text"), or undefined for an unknown id. */
export function exportFormatLabel(formatId: string): string | undefined {
  return Object.hasOwn(FORMAT_META, formatId) ? FORMAT_META[formatId]?.label : undefined;
}

function formatIds(documentCfg: DocumentCfg, win: DocWin): string[] {
  const ex = documentCfg.exporter;
  if (!ex) return [];
  const ids = typeof ex.formats === "function" ? ex.formats(win) : ex.formats;
  return ids.filter((id) => Object.hasOwn(FORMAT_META, id));
}

// Build the title-menu entry for this window: a single "Export to X…"
// item when only one format is offered, otherwise an "Export" submenu.
// Returns null for windows whose app didn't opt in.
export function buildExportMenuItem(win: DocWin, documentCfg: DocumentCfg): Menu | null {
  const ids = formatIds(documentCfg, win);
  if (ids.length === 0) return null;
  if (ids.length === 1) {
    const id = ids[0];
    const format = id === undefined ? undefined : FORMAT_META[id];
    if (!id || !format) return null;
    return new Menu(`Export to ${format.label}…`).onClick(() => runExport(win, documentCfg, id));
  }
  return new Menu("Export").replaceItems(
    ids.flatMap((id) => {
      const format = FORMAT_META[id];
      return format ? [new Menu(format.label).onClick(() => runExport(win, documentCfg, id))] : [];
    }),
  );
}

// Produce the payload, ask the user where to put it, then write it into
// the VFS; whether it was written. Errors surface as a dialog rather than
// failing silently.
export async function runExport(
  win: DocWin,
  documentCfg: DocumentCfg,
  formatId: string,
): Promise<boolean> {
  // Exporting is an operation on THIS document window — overwrite confirm and
  // failure notices sheet onto it.
  const meta = propertyAt(FORMAT_META, formatId);
  const ex = documentCfg.exporter;
  if (!meta || !ex || typeof ex.build !== "function") return false;

  const srcPath = await currentPath(win);
  const stem = stripExt(basename(srcPath || "")) || documentCfg.appLabel || "Document";
  const defaultName = `${stem}.${meta.ext}`;
  // Start the picker in the document's own folder, except for drafts —
  // those live in the app's data folder, so steer to Documents instead.
  const inPlace = srcPath && !isDraftPath(documentCfg, srcPath) ? dirname(srcPath) : "";
  const startPath = inPlace || folder("documents");

  // Ask for the destination first so the dialog opens instantly; the
  // (possibly slow) rasterization happens only after the user commits.
  const target = await pickPath({
    parent: win,
    mode: "save",
    defaultName,
    startPath,
    title: `Export as ${meta.label}`,
    okLabel: "Export",
  });
  if (!target) return false;

  const idAt = (path: string) =>
    vfsStat(path).then(
      (there) => there?.id ?? null,
      () => null,
    );
  // The folder that was picked, and the file that may be replaced.
  const chosen = await idAt(dirname(target));
  let replaces: string | null = null;
  const mayReplace = async () => {
    for (let asked = 0; ; asked++) {
      const there = await idAt(target);
      if (there === null || there === replaces) return true;
      if (asked === MOST_ASKED) {
        await alertDialog(
          `Another program keeps replacing “${basename(target)}”. Try another name.`,
          {
            parent: win,
            title: "Export",
          },
        );
        return false;
      }
      const ok = await confirmDialog(`Replace “${basename(target)}”?`, {
        parent: win,
        title: "Export",
        okLabel: "Replace",
        cancelLabel: "Cancel",
      });
      if (!ok) return false;
      replaces = there;
    }
  };
  if (!(await mayReplace())) return false;

  let content: unknown;
  try {
    content = await ex.build(win, formatId);
  } catch (e) {
    console.error("[export] build failed:", e);
    await alertDialog("Couldn’t export this document.", { parent: win, title: "Export" });
    return false;
  }
  if (content == null) return false;
  // While it was made, another file may have come there.
  if (!(await mayReplace())) return false;

  try {
    if ((await idAt(dirname(target))) !== chosen)
      throw new YoreError(`${dirname(target)} is another folder by now`, "EMOVED");
    await vfsWrite(target, recordFor(meta, content, basename(target)));
    return true;
  } catch (e) {
    console.error("[export] write failed:", e);
    await alertDialog("Couldn’t save the export. Try another folder.", {
      parent: win,
      title: "Export",
    });
    return false;
  }
}
