// Version History dialog — system-level browser for a record's VFS
// version history (issue #59). Opened from the shared icon context
// menu (Filer tiles + desktop icons). Lists snapshots newest-first;
// View expands an inline preview (line diff vs the current content for
// text records, the stored image for image records), Restore writes a
// version's content back onto the live record (the pre-restore state is
// captured as a new version first, so restoring is always undoable —
// hence no confirm step), Delete drops a single snapshot from history.

import { customDialog } from "./dialog.js";
import { importCss } from "./css-import.js";
import {
  listVersionsById,
  readVersionById,
  restoreVersionById,
  deleteVersionById,
  readById,
} from "./vfs/index.js";
import { diffLines, collapseContext } from "./diff-lines.js";

const sheet = importCss(import.meta.url, "../css/version-history.css");

function formatSize(bytes) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

function isImageBody(snapshot) {
  if (snapshot?.type === "image") return true;
  return typeof snapshot?.body === "string" && snapshot.body.startsWith("data:image/");
}

// Render a collapsed line diff (version → current) into `panel`.
// Marker glyphs are textContent on a presentational column, not icons —
// they're diff notation, same as a terminal diff.
function renderDiff(panel, versionBody, currentBody) {
  const diff = collapseContext(diffLines(versionBody, currentBody));
  if (!diff) {
    const note = document.createElement("div");
    note.className = "cb-vh-note";
    note.textContent = "Too large to diff — showing this version's content.";
    const pre = document.createElement("pre");
    pre.className = "cb-vh-plain";
    pre.textContent = versionBody;
    panel.append(note, pre);
    return;
  }
  if (!diff.some((l) => l.kind === "del" || l.kind === "add")) {
    const note = document.createElement("div");
    note.className = "cb-vh-note";
    note.textContent = "Same content as the current file.";
    panel.appendChild(note);
    return;
  }
  const legend = document.createElement("div");
  legend.className = "cb-vh-note";
  legend.textContent = "Changes since this version — − this version, + current";
  panel.appendChild(legend);
  const box = document.createElement("div");
  box.className = "cb-vh-diff";
  for (const line of diff) {
    const row = document.createElement("div");
    if (line.kind === "skip") {
      row.className = "cb-vh-diff-skip";
      row.textContent = `⋯ ${line.count} unchanged line${line.count === 1 ? "" : "s"}`;
    } else {
      row.className = "cb-vh-diff-line is-" + line.kind;
      const marker = document.createElement("span");
      marker.className = "cb-vh-diff-marker";
      marker.textContent = line.kind === "del" ? "−" : line.kind === "add" ? "+" : " ";
      const text = document.createElement("span");
      text.className = "cb-vh-diff-text";
      text.textContent = line.text || " ";
      row.append(marker, text);
    }
    box.appendChild(row);
  }
  panel.appendChild(box);
}

async function buildPreview(panel, entryId, vid) {
  const version = await readVersionById(entryId, vid);
  const snapshot = version?.snapshot;
  if (!snapshot) {
    panel.textContent = "This version is gone.";
    return;
  }
  if (isImageBody(snapshot)) {
    const img = document.createElement("img");
    img.className = "cb-vh-image";
    img.alt = "Version preview";
    img.src = snapshot.body;
    panel.appendChild(img);
    return;
  }
  if (typeof snapshot.body === "string") {
    let currentBody = "";
    try {
      const cur = await readById(entryId);
      currentBody = typeof cur?.body === "string" ? cur.body : "";
    } catch {}
    renderDiff(panel, snapshot.body, currentBody);
    return;
  }
  const note = document.createElement("div");
  note.className = "cb-vh-note";
  note.textContent = "No preview for this file type.";
  panel.appendChild(note);
}

export async function openVersionHistory(entry) {
  const body = document.createElement("div");
  body.className = "cb-vh";

  const list = document.createElement("div");
  list.className = "cb-vh-list";
  const status = document.createElement("div");
  status.className = "cb-vh-status";
  body.append(list, status);

  async function refresh() {
    const versions = await listVersionsById(entry.id);
    list.textContent = "";
    if (versions.length === 0) {
      const empty = document.createElement("div");
      empty.className = "cb-vh-empty";
      empty.textContent = "No older versions. Edits create them automatically.";
      list.appendChild(empty);
      return;
    }
    for (const v of versions) {
      const row = document.createElement("div");
      row.className = "cb-vh-row";

      const meta = document.createElement("div");
      meta.className = "cb-vh-meta";
      const when = document.createElement("span");
      when.className = "cb-vh-when";
      when.textContent = new Date(v.ts).toLocaleString();
      const size = document.createElement("span");
      size.className = "cb-vh-size";
      size.textContent = formatSize(v.size);
      meta.append(when, size);

      const actions = document.createElement("div");
      actions.className = "cb-vh-actions";
      const viewBtn = document.createElement("button");
      viewBtn.textContent = "View";
      const restoreBtn = document.createElement("button");
      restoreBtn.textContent = "Restore";
      restoreBtn.addEventListener("click", async () => {
        try {
          await restoreVersionById(entry.id, v.vid);
          status.textContent = "Restored the version from " + when.textContent + ".";
        } catch (err) {
          console.error("[version-history] restore failed:", err);
          status.textContent = "Restore failed.";
        }
        await refresh();
      });
      const deleteBtn = document.createElement("button");
      deleteBtn.textContent = "Delete";
      deleteBtn.addEventListener("click", async () => {
        try {
          await deleteVersionById(entry.id, v.vid);
          status.textContent = "Deleted the version from " + when.textContent + ".";
        } catch (err) {
          console.error("[version-history] delete failed:", err);
          status.textContent = "Delete failed.";
        }
        await refresh();
      });
      actions.append(viewBtn, restoreBtn, deleteBtn);

      row.append(meta, actions);
      list.appendChild(row);

      // Inline preview panel, toggled by View. Built lazily on first
      // open; rebuilt on each re-open so the diff tracks the current
      // content (a Restore in between changes the right-hand side).
      const panel = document.createElement("div");
      panel.className = "cb-vh-panel";
      panel.hidden = true;
      list.appendChild(panel);
      viewBtn.addEventListener("click", async () => {
        if (!panel.hidden) {
          panel.hidden = true;
          viewBtn.textContent = "View";
          return;
        }
        panel.textContent = "";
        try {
          await buildPreview(panel, entry.id, v.vid);
        } catch (err) {
          console.error("[version-history] preview failed:", err);
          panel.textContent = "Preview failed.";
        }
        panel.hidden = false;
        viewBtn.textContent = "Hide";
      });
    }
  }

  await refresh();
  await customDialog({
    title: "Version History — " + (entry.label || entry.name),
    body,
    okLabel: "Close",
    cancel: false,
    styles: [sheet],
  });
}
