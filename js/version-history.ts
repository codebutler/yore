// Version History dialog — system-level browser for a record's VFS
// version history (issue #59). Opened from the shared icon context
// menu (Filer tiles + desktop icons). Lists snapshots newest-first;
// View expands an inline preview (line diff vs the current content for
// text records, the stored image for image records), Restore writes a
// version's content back onto the live record (the pre-restore state is
// captured as a new version first, so restoring is always undoable —
// hence no confirm step), Delete drops a single snapshot from history.
//
// Body is built from sdk/gui toolkit widgets (shell-migration epic #420,
// picker-family PR-A6) — css/version-history.css is retired; every rule
// that survives lives as a fluent style call below. The dead-CSS
// archaeology finding worth recording: the classic sheet's
// `.cb-vh-row + .cb-vh-row { border-top: ... }` adjacent-sibling rule
// NEVER matched — a `.cb-vh-panel` element is unconditionally inserted
// between every pair of rows (present even while `hidden`), so no two
// `.cb-vh-row` elements were ever direct siblings. Verified via
// getComputedStyle on the pre-port rev (both `border-top: 0px none`).
// So the port carries no row-separator styling — that's parity, not a
// regression.
//
// This module sits in the shared icon-context-menu's static import graph
// (desktop/filer → icon-menu.js → version-history.js, pre-swControlled),
// so — exactly like js/dialog.js and js/properties-window.js — the
// toolkit is pulled in with a memoized DYNAMIC import rather than a
// static top-level one; a static `sdk/gui/toolkit.ts` import here would
// break the very first, pre-service-worker page load.

import { customDialog } from "./dialog.ts";
import {
  listVersionsById,
  readVersionById,
  restoreVersionById,
  deleteVersionById,
  readById,
} from "./vfs/index.ts";
import { diffLines, collapseContext } from "./diff-lines.ts";

let toolkitPromise = null;
function loadToolkit() {
  return (toolkitPromise ??= import("../sdk/gui/toolkit.ts"));
}

function formatSize(bytes: string | number) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function isImageBody(snapshot: { type: string; body: string; }) {
  if (snapshot?.type === "image") return true;
  return typeof snapshot?.body === "string" && snapshot.body.startsWith("data:image/");
}

// A dim 13px note line — reproduces `.cb-vh-note` (fg(.6), 2px 0 4px pad).
function note(tk: { Label: new () => { (): any; new(): any; size: { (arg0: number): { (): any; new(): any; color: { (arg0: any): { (): any; new(): any; padT: { (arg0: number): { (): any; new(): any; padB: { (arg0: number): { (): any; new(): any; text: { (arg0: any): any; new(): any; }; }; new(): any; }; }; new(): any; }; }; new(): any; }; }; new(): any; }; }; fg: (arg0: number) => any; }, text: string) {
  return new tk.Label().size(13).color(tk.fg(0.6)).padT(2).padB(4).text(text);
}

// Render a collapsed line diff (version → current) into `panel` (a Box
// widget, already cleared by the caller). Marker glyphs are plain text on
// a presentational column, not icons — they're diff notation, same as a
// terminal diff (kept as literal +/− characters, not glyph sprites).
function renderDiff(tk: { fg?: any; warn?: any; share?: any; Box?: any; Span?: any; CodeBlock?: any; }, panel: { child: (arg0: any) => void; }, versionBody: any, currentBody: string) {
  const { Box, Span, CodeBlock } = tk;
  const diff = collapseContext(diffLines(versionBody, currentBody));
  if (!diff) {
    panel.child(note(tk, "Too large to diff — showing this version's content."));
    panel.child(new CodeBlock(versionBody).maxH(160).scrollY().size(14).lineHeight(1.25).m(0));
    return;
  }
  if (!diff.some((l) => l.kind === "del" || l.kind === "add")) {
    panel.child(note(tk, "Same content as the current file."));
    return;
  }
  panel.child(note(tk, "Changes since this version — − this version, + current"));
  const box = new Box().maxH(160).scrollY().size(14).lineHeight(1.25);
  for (const line of diff) {
    if (line.kind === "skip") {
      box.child(
        new Box()
          .color(tk.fg(0.45))
          .italic()
          .padY(1)
          .text(`⋯ ${line.count} unchanged line${line.count === 1 ? "" : "s"}`),
      );
      continue;
    }
    const row = new Box().flexRow().gap(6).preWrap().wordBreak("break-word");
    if (line.kind === "del") row.color(tk.warn(1)).bg(tk.warn(0.08));
    else if (line.kind === "add") row.color(tk.share(1)).bg(tk.share(0.08));
    const marker = new Span(line.kind === "del" ? "−" : line.kind === "add" ? "+" : " ")
      .flexNone()
      .w("1ch")
      .noSelect();
    const text = new Span(line.text || " ");
    row.child(marker).child(text);
    box.child(row);
  }
  panel.child(box);
}

async function buildPreview(tk: { Label: new () => { (): any; new(): any; text: { (arg0: string): any; new(): any; }; }; Img: new () => { (): any; new(): any; w: { (arg0: string): { (): any; new(): any; h: { (arg0: string): { (): any; new(): any; maxW: { (arg0: string): { (): any; new(): any; maxH: { (arg0: number): { (): any; new(): any; border: { (arg0: any): { (): any; new(): any; bg: { (arg0: any): any; new(): any; }; }; new(): any; }; }; new(): any; }; }; new(): any; }; }; new(): any; }; }; new(): any; }; }; fg: (arg0: number) => any; bgInput: () => any; }, panel: { child: (arg0: any) => void; }, entryId: any, vid: any) {
  const version = await readVersionById(entryId, vid);
  const snapshot = version?.snapshot;
  if (!snapshot) {
    panel.child(new tk.Label().text("This version is gone."));
    return;
  }
  if (isImageBody(snapshot)) {
    const img = new tk.Img()
      .w("auto")
      .h("auto")
      .maxW("100%")
      .maxH(160)
      .border(tk.fg(0.2))
      .bg(tk.bgInput());
    // `<img>` is inline by default — its containing line box stays at least
    // font-line-height tall even with vertical-align, so a 1px-tall preview
    // still reserved ~20px of panel height. The classic `.cb-vh-image` rule
    // set `display: block` to collapse the panel to the image's own height;
    // no toolkit fluent method exposes `display`, so this is a direct style
    // write (allowed here — this is a system module, not gated app code).
    img.el.style.display = "block";
    img.attr("alt", "Version preview");
    img.src(snapshot.body);
    panel.child(img);
    return;
  }
  if (typeof snapshot.body === "string") {
    let currentBody = "";
    try {
      const cur = await readById(entryId);
      currentBody = typeof cur?.body === "string" ? cur.body : "";
    } catch {}
    renderDiff(tk, panel, snapshot.body, currentBody);
    return;
  }
  panel.child(note(tk, "No preview for this file type."));
}

export async function openVersionHistory(entry: { id: any; label: any; name: any; }) {
  const tk = await loadToolkit();
  const { Box, Label, Button } = tk;

  const list = new Box().maxH(320).scrollY().border(tk.fg(0.25)).bg(tk.bgInput());
  const status = new Label().minH(18).mT(6).size(13).color(tk.fg(0.65));
  const body = new Box().w(440).maxW("70vw");
  body.child(list).child(status);

  function clearList() {
    while (list.el.firstChild) list.el.removeChild(list.el.firstChild);
  }

  async function refresh() {
    clearList();
    const versions = await listVersionsById(entry.id);
    if (versions.length === 0) {
      list.child(
        new Label()
          .padX(10)
          .padY(14)
          .italic()
          .color(tk.fg(0.55))
          .text("No older versions. Edits create them automatically."),
      );
      return;
    }
    for (const v of versions) {
      const whenText = new Date(v.ts).toLocaleString();

      const when = new Label().ellipsis().text(whenText);
      const size = new Label()
        .size(13)
        .color(tk.fg(0.55))
        .whiteSpace("nowrap")
        .text(formatSize(v.size));
      const meta = new Box().flexRow().items("baseline").gap(8).minW(0);
      meta.child(when).child(size);

      // Inline preview panel, toggled by View. Built lazily on first open;
      // rebuilt on each re-open so the diff tracks the current content (a
      // Restore in between changes the right-hand side).
      const panel = new Box()
        .padT(4)
        .padX(8)
        .padB(8)
        .borderTop(tk.fg(0.2), "dashed")
        .bg(tk.fg(0.04));
      panel.el.hidden = true;

      const viewBtn = new Button("View").minW(0);
      viewBtn.onClick(async () => {
        if (!panel.el.hidden) {
          panel.el.hidden = true;
          viewBtn.text("View");
          return;
        }
        while (panel.el.firstChild) panel.el.removeChild(panel.el.firstChild);
        try {
          await buildPreview(tk, panel, entry.id, v.vid);
        } catch (err) {
          console.error("[version-history] preview failed:", err);
          panel.child(new Label().text("Preview failed."));
        }
        panel.el.hidden = false;
        viewBtn.text("Hide");
      });
      const restoreBtn = new Button("Restore").minW(0);
      restoreBtn.onClick(async () => {
        try {
          await restoreVersionById(entry.id, v.vid);
          status.text("Restored the version from " + whenText + ".");
        } catch (err) {
          console.error("[version-history] restore failed:", err);
          status.text("Restore failed.");
        }
        await refresh();
      });
      const deleteBtn = new Button("Delete").minW(0);
      deleteBtn.onClick(async () => {
        try {
          await deleteVersionById(entry.id, v.vid);
          status.text("Deleted the version from " + whenText + ".");
        } catch (err) {
          console.error("[version-history] delete failed:", err);
          status.text("Delete failed.");
        }
        await refresh();
      });
      const actions = new Box().flexRow().gap(4).flexNone();
      actions.child(viewBtn).child(restoreBtn).child(deleteBtn);

      const row = new Box().flexRow().items("center").justify("between").gap(10).padY(4).padX(8);
      row.child(meta).child(actions);

      list.child(row).child(panel);
    }
  }

  await refresh();
  await customDialog({
    title: "Version History — " + (entry.label || entry.name),
    body,
    okLabel: "Close",
    cancel: false,
  });
}
