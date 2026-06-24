// Properties window — small cb-window showing a label/value table of an
// entry's metadata. Replaces the old browser alert.
//
// Self-updating via followById: the window remembers the entry's
// inode id (not its path). When the file is renamed/moved/modified
// the helper fires and we re-fetch + repaint. When the file is
// deleted the window closes itself.

import { mountWindow } from "./app-mount.js";
import { importCss } from "./css-import.js";
// Properties body is isolated like every app window; adopt its own sheet
// into the shadow root (it's no longer reachable from the global document).
const styleSheet = importCss(import.meta.url, "../css/cb-properties.css");
import { restoreFromTrash, isSharedPath, readBlob } from "./vfs/index.js";
import { closeWindow } from "./window-actions.js";
import { followById } from "./follow-by-id.js";
import { createGlyph, glyphForEntry } from "./icon-glyph.js";

const TRASH_PREFIX = "/Home/Trash/";
function isInTrash(path) {
  return typeof path === "string" && path.startsWith(TRASH_PREFIX);
}

// Record fields skipped from the auto-Metadata section. Identity,
// type/creator routing, the body bytes, and anything already surfaced
// in the core File section above. Anything not in here gets a row —
// so when a new app hangs a custom xattr on its records (Stickies'
// x/y/w/h/color, etc.) it shows up in Info without changes here.
const SYSTEM_FIELDS = new Set([
  "id",
  "parentId",
  "children",
  "name",
  "label",
  "type",
  "creator",
  "kind",
  "body",
  "blob",
  "file",
  "mime",
  "size",
  "_resolvedSize",
  "path",
  "target",
  "appId",
  "year",
  "modifiedAt",
  "originalPath",
  "trashed",
  "trashedAt",
  "origName",
  "handle",
  "icon",
  "writable", // synthesized by the VFS reshape, not an xattr
]);

function formatBytes(n) {
  if (!n) return "0 bytes";
  if (n < 1024) return n + (n === 1 ? " byte" : " bytes");
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
  return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
}

// Best-effort byte count for an entry. OS-dropped files carry an explicit
// `size`; inline records (notes, data-URL images) report their blob/body
// length. Static `file:`-backed entries (bundled PDFs, etc.) carry none of
// these, so showProperties resolves their size by reading the blob and
// stashes it on `_resolvedSize` for the row below.
function entrySize(entry) {
  if (typeof entry._resolvedSize === "number") return entry._resolvedSize;
  if (typeof entry.size === "number") return entry.size;
  if (entry.blob && typeof entry.blob.size === "number") return entry.blob.size;
  if (typeof entry.body === "string") return entry.body.length;
  return null;
}

function titleCase(key) {
  // camelCase / snake_case / kebab-case → "Title Case". Single-letter
  // keys (x, y, w, h) become "X", "Y", "W", "H".
  const spaced = String(key)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ");
  return spaced.replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatValue(v) {
  if (v == null) return "";
  if (typeof v === "boolean") return v ? "Yes" : "No";
  if (typeof v === "number") return String(v);
  if (typeof v === "string") return v;
  // Objects / arrays — pretty print. Won't render giant blobs because
  // the deny-list above already drops body / blob / file.
  try {
    return JSON.stringify(v, null, 2);
  } catch {
    return String(v);
  }
}

function row(label, value) {
  const r = document.createElement("div");
  r.className = "cb-props-row";
  const l = document.createElement("div");
  l.className = "cb-props-label";
  l.textContent = label;
  const v = document.createElement("div");
  v.className = "cb-props-value";
  v.textContent = value;
  r.appendChild(l);
  r.appendChild(v);
  return r;
}

function sectionHeading(text) {
  const h = document.createElement("div");
  h.className = "cb-props-section";
  h.textContent = text;
  return h;
}

/**
 * @param {*} entry
 * @param {{ onRestore?: any }} [opts]
 */
function buildBody(entry, { onRestore } = {}) {
  const root = document.createElement("div");
  root.className = "cb-props";
  const head = document.createElement("div");
  head.className = "cb-props-head";
  head.appendChild(
    createGlyph(glyphForEntry(entry), {
      className: "cb-props-icon",
      isAlias: entry.type === "alias" || entry.type === "shortcut",
      isShared: entry.type === "folder" && isSharedPath(entry.path),
      fallbackClass: "cb-glyph-fallback",
    }),
  );
  const title = document.createElement("div");
  title.className = "cb-props-title";
  title.textContent = entry.label || entry.name || "";
  head.appendChild(title);
  root.appendChild(head);

  const inTrash = isInTrash(entry.path);

  const list = document.createElement("div");
  list.className = "cb-props-list";
  if (inTrash && entry.originalPath) {
    list.appendChild(row("Original Path", entry.originalPath));
  } else {
    list.appendChild(row("Path", entry.path || ""));
  }
  list.appendChild(row("Type", entry.type || ""));
  if (entry.type !== "folder") {
    const size = entrySize(entry);
    if (size != null) list.appendChild(row("Size", formatBytes(size)));
  }
  if (entry.target) list.appendChild(row("Target", entry.target));
  if (entry.appId) list.appendChild(row("App", entry.appId));
  if (entry.year) list.appendChild(row("Year", entry.year));
  if (entry.modifiedAt) {
    list.appendChild(row("Modified", new Date(entry.modifiedAt).toLocaleString()));
  }
  root.appendChild(list);

  // Auto-metadata: every own field on the record that isn't already
  // shown in the File section above and isn't system bookkeeping. Drives
  // Stickies' x/y/w/h/color rows for free — and any future app's
  // record-level xattrs. Re-renders on followById fires from
  // showProperties below, so dragging a sticky updates its open Info
  // window live.
  const metaRows = [];
  for (const key of Object.keys(entry)) {
    if (SYSTEM_FIELDS.has(key)) continue;
    const value = entry[key];
    if (value === undefined) continue;
    metaRows.push(row(titleCase(key), formatValue(value)));
  }
  if (metaRows.length) {
    root.appendChild(sectionHeading("Metadata"));
    const meta = document.createElement("div");
    meta.className = "cb-props-list";
    for (const r of metaRows) meta.appendChild(r);
    root.appendChild(meta);
  }

  if (inTrash) {
    const actions = document.createElement("div");
    actions.className = "cb-props-actions";
    const btn = document.createElement("button");
    btn.className = "cb-props-button";
    btn.textContent = "Restore";
    btn.addEventListener("click", () => onRestore?.());
    actions.appendChild(btn);
    root.appendChild(actions);
  }

  return root;
}

function repaint(win, entry, opts) {
  const root = win.$root;
  if (!root) return;
  while (root.firstChild) root.removeChild(root.firstChild);
  root.appendChild(buildBody(entry, opts));
  win.setTitle((entry.label || entry.name || "Info").toUpperCase());
}

// Read the entry's bytes to learn its size when no cheap field carries it.
// Mutates `entry` in place (caches `_resolvedSize`) so subsequent repaints
// reuse it. Returns true if a size was resolved (caller repaints).
async function resolveSize(entry) {
  if (!entry || entry.type === "folder") return false;
  if (entrySize(entry) != null) return false;
  try {
    const blob = await readBlob(entry.path);
    if (blob && typeof blob.size === "number") {
      entry._resolvedSize = blob.size;
      return true;
    }
  } catch {
    /* size stays unknown — no row */
  }
  return false;
}

export async function showProperties(entry) {
  let currentEntry = entry;
  const onRestore = async () => {
    try {
      await restoreFromTrash(currentEntry.path);
    } catch (err) {
      console.error("[properties] restore failed:", err);
    }
  };
  const win = await mountWindow({
    app: "properties",
    title: "Info",
    // Utility window: no minimize, no maximize, no task button (it
    // lives only on the desktop). The `utility` flag also opts into
    // the compact titlebar styling in cb-window.css.
    utility: true,
    noMinimize: true,
    noMaximize: true,
    noTaskButton: true,
    minWidth: 280,
    minHeight: 240,
    width: 360,
    height: 360,
    isolated: true,
    styles: [styleSheet],
    body: () => buildBody(currentEntry, { onRestore }),
  });

  // Resolve the byte size for entries that don't carry it cheaply (static
  // file:-backed bundles), then repaint the now-known Size row.
  if (await resolveSize(currentEntry)) repaint(win, currentEntry, { onRestore });

  // Listing-mount entries (synthesized 'listing:' ids) don't change
  // underneath us — no need to subscribe.
  if (!entry.id || (typeof entry.id === "string" && entry.id.startsWith("listing:"))) {
    return;
  }

  const unfollow = followById(entry.id, {
    onChange: async (fresh) => {
      if (!fresh) return;
      currentEntry = fresh;
      repaint(win, fresh, { onRestore });
      if (await resolveSize(fresh)) repaint(win, fresh, { onRestore });
    },
    onGone: () => closeWindow(win),
  });

  // Drop the subscription when the window leaves the DOM.
  const obs = new MutationObserver(() => {
    if (!document.body.contains(win)) {
      unfollow();
      obs.disconnect();
    }
  });
  obs.observe(document.body, { childList: true, subtree: true });
}
