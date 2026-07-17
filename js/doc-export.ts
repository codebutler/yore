// Shared "Export" for document-window apps (Text/Page/Slide/Sheet/Paint).
// document-window.js drops an Export entry into the title menu (below
// Save); this module owns the format catalogue, the menu shape (single
// item vs. submenu), and the save-into-VFS flow.
//
// An app opts in by adding an `exporter` to its mountWindow `document`
// config:
//
//   exporter: {
//     formats: ['pdf', 'md'],            // ids from FORMAT_META, or () => [...]
//     async build(win, formatId) {       // produce the bytes for one format
//       // 'pdf'   → return a Blob (use js/export-pdf.js helpers)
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

import { pickPath } from "./file-picker.ts";
import { alertDialog, confirmDialog } from "./dialog.ts";
import { write as vfsWrite, stat as vfsStat, pathFor as vfsPathFor } from "./vfs/index.ts";
import type { DocWin, DocumentCfg } from "./document-window.ts";
import type { MenuItem } from "../sdk/gui/menu.ts";

// `record` tells the VFS writer how to store the payload:
//   'file'  → binary/opaque blob record (PDF, HTML, CSV)
//   'txt'   → editable plaintext record (Markdown, plain text)
//   'image' → image record backed by a data: URL (PNG)
type FormatMeta = { label: string; ext: string; mime: string; record: string };
const FORMAT_META: Record<string, FormatMeta> = {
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
  const id = win?.dataset?.instanceKey;
  if (!id) return null;
  try {
    // Cast: js/vfs's pathFor signature is mid-conversion (junk call-site
    // union); it resolves to the record's path string, or null.
    return (await vfsPathFor(id)) as string | null;
  } catch {
    return null;
  }
}

function formatIds(documentCfg: DocumentCfg, win: DocWin): string[] {
  const ex = documentCfg?.exporter;
  if (!ex) return [];
  const ids = typeof ex.formats === "function" ? ex.formats(win) : ex.formats;
  return (ids || []).filter((id) => FORMAT_META[id]);
}

// Build the title-menu entry for this window: a single "Export to X…"
// item when only one format is offered, otherwise an "Export" submenu.
// Returns null for windows whose app didn't opt in.
export function buildExportMenuItem(win: DocWin, documentCfg: DocumentCfg): MenuItem | null {
  const ids = formatIds(documentCfg, win);
  if (ids.length === 0) return null;
  if (ids.length === 1) {
    const id = ids[0];
    return {
      label: `Export to ${FORMAT_META[id].label}…`,
      action: () => runExport(win, documentCfg, id),
    };
  }
  return {
    label: "Export",
    items: ids.map((id) => ({
      label: FORMAT_META[id].label,
      action: () => runExport(win, documentCfg, id),
    })),
  };
}

// Produce the payload, ask the user where to put it, then write it into
// the VFS. Errors surface as a dialog rather than failing silently.
export async function runExport(win: DocWin, documentCfg: DocumentCfg, formatId: string) {
  const meta = FORMAT_META[formatId];
  const ex = documentCfg?.exporter;
  if (!meta || !ex || typeof ex.build !== "function") return;

  const srcPath = await currentPath(win);
  const stem = stripExt(basename(srcPath || "")) || documentCfg.appLabel || "Document";
  const defaultName = `${stem}.${meta.ext}`;
  // Start the picker in the document's own folder, except for drafts —
  // those live in the hidden Library tree, so steer to Documents instead.
  let startPath = srcPath ? dirname(srcPath) : "/Home/Documents";
  if (!startPath || startPath.startsWith("/Home/Library")) startPath = "/Home/Documents";

  // Ask for the destination first so the dialog opens instantly; the
  // (possibly slow) rasterization happens only after the user commits.
  const target = await pickPath({
    mode: "save",
    defaultName,
    startPath,
    title: `Export as ${meta.label}`,
    okLabel: "Export",
  });
  if (!target) return;

  try {
    if (await vfsStat(target)) {
      const ok = await confirmDialog(`"${basename(target)}" already exists. Replace it?`, {
        title: "Export",
        okLabel: "Replace",
        cancelLabel: "Cancel",
      });
      if (!ok) return;
    }
  } catch {
    /* stat miss → fresh write */
  }

  let content: unknown;
  try {
    content = await ex.build(win, formatId);
  } catch (e) {
    console.error("[export] build failed:", e);
    await alertDialog("Could not prepare the export.", { title: "Export failed" });
    return;
  }
  if (content == null) return;

  try {
    await vfsWrite(target, recordFor(meta, content, basename(target)));
  } catch (e) {
    console.error("[export] write failed:", e);
    await alertDialog("Could not save the export.", { title: "Export failed" });
  }
}

// Shape a VFS record for the chosen format from whatever build() returned.
function recordFor(meta: FormatMeta, content: unknown, name: string) {
  if (meta.record === "image") {
    return { type: "image", creator: "export", body: String(content) };
  }
  if (meta.record === "txt") {
    return { type: "txt", creator: "export", body: String(content ?? "") };
  }
  // 'file' — opaque blob record (the VFS catch-all type for PDFs etc.).
  const blob =
    content instanceof Blob
      ? content
      : new Blob([String(content ?? "")], { type: `${meta.mime};charset=utf-8` });
  return {
    type: "file",
    blob,
    mime: meta.mime,
    size: blob.size,
    origName: name,
    icon: "px-file-text",
  };
}
