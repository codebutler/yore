// Version History dialog — system-level browser for a record's VFS
// version history (issue #59). Opened from the shared icon context
// menu (Filer tiles + desktop icons). Lists snapshots newest-first;
// Grouped the way the History panel groups them (version-groups.ts): named
// versions, then one group per session — the app, when, how many saves —
// collapsed to its start, named versions and end, with Revert to Start;
// View expands an inline preview (line diff vs the current content for
// text records, the stored image for image records), Restore writes a
// version's content back onto the live record (the pre-restore state is
// captured as a new version first, so restoring is always undoable —
// hence no confirm step), Delete drops a single snapshot from history.
//
// Body is built from sdk/gui toolkit widgets (shell-migration epic #420,
// picker-family PR-A6) — sdk/platform/renderer/dom/styles/version-history.css is retired; every rule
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
  listSessionsById,
  labelVersionById,
  readVersionById,
  restoreVersionById,
  deleteVersionById,
  readById,
} from "../../sdk/system/files.ts";
import { promptDialog } from "../../sdk/system/dialog.ts";
import { currentIdentity } from "../../sdk/system/identity.ts";
import {
  groupHistory,
  type SavedVersionView,
} from "../../sdk/system/documents/internal/version-groups.ts";
import { appFaceOf } from "../../sdk/system/documents/internal/app-face.ts";
import { diffLines, collapseContext } from "../../sdk/std/diff.ts";
import { documentVersionPair } from "./document-preview.ts";
import type * as ToolkitModule from "../../sdk/gui/toolkit.ts";

type Toolkit = typeof ToolkitModule;
type BoxWidget = InstanceType<Toolkit["Box"]>;

let toolkitPromise: Promise<Toolkit> | null = null;
function loadToolkit() {
  return (toolkitPromise ??= import("../../sdk/gui/toolkit.ts"));
}

export function formatSize(bytes: number | undefined) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return String(bytes) + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function isImageBody(snapshot: { type?: string; body?: string } | null | undefined) {
  if (snapshot?.type === "image") return true;
  return typeof snapshot?.body === "string" && snapshot.body.startsWith("data:image/");
}

// A dim 13px note line — reproduces `.yore-vh-note` (fg(.6), 2px 0 4px pad).
function note(tk: Toolkit, text: string) {
  return new tk.Text().size(13).foreground(tk.foregroundColor(0.6)).padT(2).padB(4).text(text);
}

// Render a collapsed line diff (version → current) into `panel` (a Box
// widget, already cleared by the caller). Marker glyphs are plain text on
// a presentational column, not icons — they're diff notation, same as a
// terminal diff (kept as literal +/− characters, not glyph sprites).
function renderDiff(tk: Toolkit, panel: BoxWidget, versionBody: string, currentBody: string) {
  const { Box, Text } = tk;
  const lines = diffLines(versionBody, currentBody);
  const diff = lines && collapseContext(lines);
  if (!diff) {
    panel.child(note(tk, "Too large to diff — showing this version's content."));
    panel.child(
      new Text(versionBody).style("codeBlock").maxH(160).scrollY().size(14).lineHeight(1.25).m(0),
    );
    return;
  }
  if (!diff.some((l) => l && (l.kind === "del" || l.kind === "add"))) {
    panel.child(note(tk, "Same content as the current file."));
    return;
  }
  panel.child(note(tk, "Changes since this version — − this version, + current"));
  const box = new Box().maxH(160).scrollY().size(14).lineHeight(1.25);
  for (const line of diff) {
    if (!line) continue;
    if (line.kind === "skip") {
      box.child(
        new Box()
          .foreground(tk.foregroundColor(0.45))
          .italic()
          .padY(1)
          .text(`⋯ ${String(line.count)} unchanged line${line.count === 1 ? "" : "s"}`),
      );
      continue;
    }
    const row = new Box().flexRow().gap(6).preWrap().wordBreak("break-word");
    if (line.kind === "del") row.foreground(tk.warningColor(1)).background(tk.warningColor(0.08));
    else if (line.kind === "add") row.foreground(tk.shareColor(1)).background(tk.shareColor(0.08));
    const marker = new Text(line.kind === "del" ? "−" : line.kind === "add" ? "+" : " ")
      .style("inline")
      .flexNone()
      .w(tk.ch(1))
      .noSelect();
    const text = new Text(line.text || " ").style("inline");
    row.child(marker).child(text);
    box.child(row);
  }
  panel.child(box);
}

async function buildPreview(tk: Toolkit, panel: BoxWidget, entryId: string, vid: number) {
  const version = await readVersionById(entryId, vid);
  const snapshot = version?.snapshot;
  if (!snapshot) {
    panel.child(new tk.Text().text("This version is gone."));
    return;
  }
  if (isImageBody(snapshot)) {
    const img = new tk.Image()
      .lazy()
      .pixelated()
      .w(tk.autoLength())
      .h(tk.autoLength())
      .maxW(tk.percent(100))
      .maxH(160)
      .border(tk.foregroundColor(0.2))
      .background(tk.inputColor());
    // `<img>` is inline by default — its containing line box stays at least
    // font-line-height tall even with vertical-align, so a 1px-tall preview
    // still reserved ~20px of panel height. The classic `.yore-vh-image` rule
    // set `display: block` to collapse the panel to the image's own height.
    img.block();
    img.alt("Version preview");
    img.source(snapshot.body as string);
    panel.child(img);
    return;
  }
  if (typeof snapshot.body === "string") {
    let currentBody = "";
    try {
      const cur = await readById(entryId);
      currentBody = typeof cur.body === "string" ? cur.body : "";
    } catch {}
    if (snapshot.type === "page") {
      const pair = documentVersionPair("page", snapshot.body, currentBody);
      if (!pair) {
        panel.child(note(tk, "Preview unavailable for this Page version."));
        return;
      }
      renderDiff(tk, panel, pair[0], pair[1]);
      return;
    }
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
    panel.child(new tk.Text().text("Preview failed."));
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
  const { Box, Text, Button } = tk;

  const list = new Box()
    .grow()
    .minH(0)
    .scrollY()
    .border(tk.foregroundColor(0.25))
    .background(tk.inputColor());
  const status = new Text().minH(18).mT(6).size(13).foreground(tk.foregroundColor(0.65));
  const body = new Box().flexCol().grow().minH(0).minW(0);
  body.child(list).child(status);

  function clearList() {
    list.clearChildren();
  }

  // Which sessions show every version (the rest show start, named, end).
  const expanded = new Set<string>();

  function versionRow(v: SavedVersionView, indent: number, inSession: boolean) {
    const role = inSession && v.role !== "step" ? v.role : "";
    const title = new Text()
      .ellipsis()
      .text(v.name ?? v.when)
      .weight(v.name ? "bold" : "normal");
    const detail = new Text()
      .size(13)
      .foreground(tk.foregroundColor(0.55))
      .nowrap()
      .text([v.name ? v.when : "", role, formatSize(v.size)].filter(Boolean).join(" · "));
    const meta = new Box().flexRow().items("baseline").gap(8).minW(0).grow();
    if (v.name) meta.child(new tk.Icon("bookmark").w(14).h(14).flexNone());
    meta.child(title).child(detail);

    // Inline preview panel, toggled by View. Rebuilt on each open so the
    // diff tracks the current content (a Restore in between changes the
    // right-hand side).
    const panel = new Box()
      .padT(4)
      .padX(8)
      .padB(8)
      .borderTop(tk.foregroundColor(0.2), 1, "dashed")
      .background(tk.foregroundColor(0.04));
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
        panel.child(new Text().text("Preview failed."));
      }
      panel.setHidden(false);
      viewBtn.text("Hide");
    });
    const restoreBtn = new Button("Restore").minW(0);
    restoreBtn.onClick(() => restore(v.vid, v.name ?? v.when));
    const more = new tk.Button()
      .look("tool")
      .icon("more-horizontal")
      .tooltip("More")
      .ariaLabel("More")
      .menu(
        new tk.Menu().replaceItems([
          new tk.Menu(v.name ? "Rename…" : "Name…").onClick(() => void name(v)),
          new tk.Menu("Delete").onClick(() => void remove(v)),
        ]),
      );
    const actions = new Box().flexRow().items("center").gap(4).flexNone();
    actions.child(viewBtn).child(restoreBtn).child(more);

    const row = new Box()
      .flexRow()
      .items("center")
      .justify("between")
      .gap(10)
      .padY(4)
      .padL(8 + indent)
      .padR(4);
    row.child(meta).child(actions);
    list.child(row).child(panel);
  }

  async function restore(vid: number, what: string) {
    try {
      await restoreVersionById(entry.id, vid);
      status.text("Restored " + what + ".");
    } catch (err) {
      console.error("[version-history] restore failed:", err);
      status.text("Restore failed.");
    }
    await refresh();
  }

  async function name(v: SavedVersionView) {
    const next = await promptDialog("Name this version:", {
      parent,
      title: "Name Version",
      defaultValue: v.name ?? "",
      okLabel: "Name",
      trim: true,
    });
    if (next == null) return;
    try {
      await labelVersionById(entry.id, v.vid, next);
      status.text(next ? `Named the version from ${v.when} “${next}”.` : "Removed the name.");
    } catch (err) {
      console.error("[version-history] naming failed:", err);
      status.text("Naming failed.");
    }
    await refresh();
  }

  async function remove(v: SavedVersionView) {
    try {
      await deleteVersionById(entry.id, v.vid);
      status.text("Deleted the version from " + v.when + ".");
    } catch (err) {
      console.error("[version-history] delete failed:", err);
      status.text("Delete failed.");
    }
    await refresh();
  }

  function heading(text: string) {
    list.child(new tk.Text(text).style("section").padX(8).padT(8).padB(2));
  }

  async function refresh() {
    clearList();
    const [versions, sessions] = await Promise.all([
      listVersionsById(entry.id),
      listSessionsById(entry.id),
    ]);
    if (versions.length === 0) {
      list.child(
        new Text()
          .padX(10)
          .padY(14)
          .italic()
          .foreground(tk.foregroundColor(0.55))
          .text("No older versions. Edits create them automatically."),
      );
      return;
    }
    const groups = groupHistory(versions, sessions, {
      now: Date.now(),
      apps: appFaceOf,
      self: currentIdentity()?.pubkey ?? null,
    });
    if (groups.named.length) {
      heading("Named");
      for (const v of groups.named) versionRow(v, 0, false);
    }
    if (groups.sessions.length) heading("Sessions");
    for (const g of groups.sessions) {
      const open = expanded.has(g.sid);
      const face = new Box().flexRow().items("center").gap(6).minW(0).grow();
      if (g.appIcon) face.child(new tk.Icon(g.appIcon).w(16).h(16).flexNone());
      face
        .child(new Text().weight("bold").nowrap().text(g.appName))
        .child(
          new Text()
            .size(13)
            .foreground(tk.foregroundColor(0.6))
            .ellipsis()
            .text(`${g.range} · ${g.summary}`),
        );
      const buttons = new Box().flexRow().gap(4).flexNone();
      if (g.versions.length > g.collapsed.length) {
        const toggle = new Button(
          open ? "Show Less" : `Show All (${String(g.versions.length)})`,
        ).minW(0);
        toggle.onClick(() => {
          if (open) expanded.delete(g.sid);
          else expanded.add(g.sid);
          void refresh();
        });
        buttons.child(toggle);
      }
      if (g.startVid != null) {
        const start = g.startVid;
        const back = new Button("Revert to Start")
          .minW(0)
          .tooltip("Put the file back as this session found it (you can undo it)");
        back.onClick(() => restore(start, `the start of ${g.appName}'s session`));
        buttons.child(back);
      }
      list.child(
        new Box()
          .flexRow()
          .items("center")
          .gap(8)
          .padY(4)
          .padX(8)
          .background(tk.foregroundColor(0.05))
          .child(face)
          .child(buttons),
      );
      for (const v of open ? g.versions : g.collapsed) versionRow(v, 18, true);
    }
    if (groups.loose.length) {
      heading("Older");
      for (const v of groups.loose) versionRow(v, 0, false);
    }
  }

  await refresh();
  await customDialog({
    parent,
    title: "Version History — " + String(entry.label || entry.name),
    body,
    okLabel: "Close",
    cancel: false,
    growBody: true,
    // Sessions, names and four actions a row need more room than a fixed
    // alert-sized dialog; the frame's grip lets the user give it more.
    resize: { width: 600, height: 480, minWidth: 460, minHeight: 300 },
  }).result();
}
