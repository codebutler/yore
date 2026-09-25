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
// `.yore-vh-row + .yore-vh-row { border-top: ... }` adjacent-sibling rule
// NEVER matched — a `.yore-vh-panel` element is unconditionally inserted
// between every pair of rows (present even while `hidden`), so no two
// `.yore-vh-row` elements were ever direct siblings. Verified via
// getComputedStyle on the pre-port rev (both `border-top: 0px none`).
// So the port carries no row-separator styling — that's parity, not a
// regression.
//
// The toolkit is memoized and loaded when Version History is opened.

import { type DialogParent } from "../../sdk/system/dialog.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import {
  listVersionsById,
  readVersionById,
  restoreVersionById,
  deleteVersionById,
  readById,
} from "../../sdk/system/files.ts";
import { diffLines, collapseContext } from "../../sdk/std/diff.ts";
import type * as ToolkitModule from "../../sdk/gui/toolkit.ts";

type Toolkit = typeof ToolkitModule;
type BoxWidget = InstanceType<Toolkit["Box"]>;

let toolkitPromise: Promise<Toolkit> | null = null;
function loadToolkit() {
  return (toolkitPromise ??= import("../../sdk/gui/toolkit.ts"));
}

export function formatSize(bytes: number | undefined) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function isImageBody(snapshot: { type?: string; body?: string } | null | undefined) {
  if (snapshot?.type === "image") return true;
  return typeof snapshot?.body === "string" && snapshot.body.startsWith("data:image/");
}

// A dim 13px note line — reproduces `.yore-vh-note` (fg(.6), 2px 0 4px pad).
function note(tk: Toolkit, text: string) {
  return new tk.Label().size(13).color(tk.foregroundColor(0.6)).padT(2).padB(4).text(text);
}

// Render a collapsed line diff (version → current) into `panel` (a Box
// widget, already cleared by the caller). Marker glyphs are plain text on
// a presentational column, not icons — they're diff notation, same as a
// terminal diff (kept as literal +/− characters, not glyph sprites).
function renderDiff(tk: Toolkit, panel: BoxWidget, versionBody: string, currentBody: string) {
  const { Box, Span, CodeBlock } = tk;
  const lines = diffLines(versionBody, currentBody);
  const diff = lines && collapseContext(lines);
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
          .color(tk.foregroundColor(0.45))
          .italic()
          .padY(1)
          .text(`⋯ ${line.count} unchanged line${line.count === 1 ? "" : "s"}`),
      );
      continue;
    }
    const row = new Box().flexRow().gap(6).preWrap().wordBreak("break-word");
    if (line.kind === "del") row.color(tk.warningColor(1)).bg(tk.warningColor(0.08));
    else if (line.kind === "add") row.color(tk.shareColor(1)).bg(tk.shareColor(0.08));
    const marker = new Span(line.kind === "del" ? "−" : line.kind === "add" ? "+" : " ")
      .flexNone()
      .w(tk.ch(1))
      .noSelect();
    const text = new Span(line.text || " ");
    row.child(marker).child(text);
    box.child(row);
  }
  panel.child(box);
}

async function buildPreview(tk: Toolkit, panel: BoxWidget, entryId: string, vid: number) {
  const version = await readVersionById(entryId, vid);
  const snapshot = version?.snapshot;
  if (!snapshot) {
    panel.child(new tk.Label().text("This version is gone."));
    return;
  }
  if (isImageBody(snapshot)) {
    const img = new tk.Img()
      .w(tk.autoLength())
      .h(tk.autoLength())
      .maxW(tk.percent(100))
      .maxH(160)
      .border(tk.foregroundColor(0.2))
      .bg(tk.inputColor());
    // `<img>` is inline by default — its containing line box stays at least
    // font-line-height tall even with vertical-align, so a 1px-tall preview
    // still reserved ~20px of panel height. The classic `.yore-vh-image` rule
    // set `display: block` to collapse the panel to the image's own height.
    img.block();
    img.alt("Version preview");
    img.src(snapshot.body as string);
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

/** One version's preview — an image, a line diff against the current
 *  content, or a note — for a surface of its own (the History panel). */
export async function buildVersionPreview(entryId: string, vid: number) {
  const tk = await loadToolkit();
  const panel = new tk.Box().flexCol();
  try {
    await buildPreview(tk, panel, entryId, vid);
  } catch (err) {
    console.error("[version-history] preview failed:", err);
    panel.child(new tk.Label().text("Preview failed."));
  }
  return panel;
}

// `parent` is the window the history was opened from (a Filer folder window),
// so it sheets onto it; opened from a desktop icon there is no window and it
// stays a centered screen modal.
export async function openVersionHistory(
  entry: { id: string; label?: string; name?: string },
  parent: DialogParent = null,
) {
  const tk = await loadToolkit();
  const { Box, Label, Button } = tk;

  const list = new Box().maxH(320).scrollY().border(tk.foregroundColor(0.25)).bg(tk.inputColor());
  const status = new Label().minH(18).mT(6).size(13).color(tk.foregroundColor(0.65));
  const body = new Box().w(440).maxW("70vw");
  body.child(list).child(status);

  function clearList() {
    list.clearChildren();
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
          .color(tk.foregroundColor(0.55))
          .text("No older versions. Edits create them automatically."),
      );
      return;
    }
    for (const v of versions) {
      const whenText = new Date(v.ts).toLocaleString();

      const when = new Label().ellipsis().text(whenText);
      const size = new Label()
        .size(13)
        .color(tk.foregroundColor(0.55))
        .nowrap()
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
        .borderTop(tk.foregroundColor(0.2), 1, "dashed")
        .bg(tk.foregroundColor(0.04));
      panel.setHidden(true);

      const viewBtn = new Button("View").minW(0);
      viewBtn.onClick(async () => {
        if (!panel.isHidden()) {
          panel.setHidden(true);
          viewBtn.text("View");
          return;
        }
        panel.clearChildren();
        try {
          await buildPreview(tk, panel, entry.id, v.vid);
        } catch (err) {
          console.error("[version-history] preview failed:", err);
          panel.child(new Label().text("Preview failed."));
        }
        panel.setHidden(false);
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
    parent,
    title: "Version History — " + (entry.label || entry.name),
    body,
    okLabel: "Close",
    cancel: false,
  }).result();
}
