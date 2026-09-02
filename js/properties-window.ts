// Properties window — small yore-window showing a label/value table of an
// entry's metadata. Replaces the old browser alert.
//
// Self-updating via followById: the window remembers the entry's
// inode id (not its path). When the file is renamed/moved/modified
// the helper fires and we re-fetch + repaint. When the file is
// deleted the window closes itself.
//
// Body is built from sdk/gui toolkit widgets (shell-migration epic #420,
// picker-family PR-A5) — css/yore-properties.css is retired; every rule that
// survives lives as a fluent style call below. The toolkit is memoized and
// loaded only when a Properties window is opened.

import { mountWindow } from "./app-mount.ts";
import type * as ToolkitModule from "../sdk/gui/toolkit.ts";
import type { Box as LegacyBox } from "../sdk/gui/internal/legacy/box.ts";
import { restoreFromTrash, isSharedPath, readBlob } from "./vfs/index.ts";
import { closeWindow } from "./window-actions.ts";
import { followById } from "./follow-by-id.ts";
import { createGlyph, glyphForEntry, upgradeGlyphWhenDetected } from "./icon-glyph.ts";
import type { WindowHandle } from "../sdk/platform/window.ts";

// mountWindow stamps setTitle on the window element; type it locally
// (WindowEl doesn't declare it).
type PropsWin = WindowHandle;

// The slice of a VFS entry this window reads (structural — callers pass
// desktop/Filer entries of varying shapes).
type PropsEntry = {
  id?: string;
  type?: string;
  path?: string;
  label?: string;
  name?: string;
  size?: number;
  blob?: { size?: number };
  body?: unknown;
  _resolvedSize?: number;
};

// buildBody reads the core File fields plus a few extra named rows AND
// iterates every remaining own field for the Metadata section, so it needs
// an index signature on top of PropsEntry's shape.
type BuildEntry = PropsEntry & {
  target?: string;
  appId?: string;
  year?: string | number;
  modifiedAt?: number;
  originalPath?: string | null;
  [key: string]: unknown;
};

type Toolkit = Omit<typeof ToolkitModule, "Box"> & { Box: typeof LegacyBox };
type PropsBody = InstanceType<Toolkit["Box"]>;

let toolkitPromise: Promise<Toolkit> | null = null;
function loadToolkit() {
  return (toolkitPromise ??= Promise.all([
    import("../sdk/gui/toolkit.ts"),
    import("../sdk/gui/internal/legacy/box.ts"),
  ]).then(([toolkit, { Box }]) => ({ ...toolkit, Box })));
}

const TRASH_PREFIX = "/Home/Trash/";
function isInTrash(path: string) {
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
  "forks", // named alternate streams — payload bytes, like blob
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

function formatBytes(n: number) {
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
function entrySize(entry: PropsEntry) {
  if (typeof entry._resolvedSize === "number") return entry._resolvedSize;
  if (typeof entry.size === "number") return entry.size;
  if (entry.blob && typeof entry.blob.size === "number") return entry.blob.size;
  if (typeof entry.body === "string") return entry.body.length;
  return null;
}

function titleCase(key: string) {
  // camelCase / snake_case / kebab-case → "Title Case". Single-letter
  // keys (x, y, w, h) become "X", "Y", "W", "H".
  const spaced = String(key)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ");
  return spaced.replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatValue(v: unknown) {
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

// Appends one label/value pair as two grid items (`list` is a
// `gridCols("max-content 1fr")` Box — no row wrapper needed since the grid
// itself places children two-per-row in document order, the toolkit
// equivalent of the classic `.yore-props-row { display: contents }`).
function addRow(tk: Toolkit, list: InstanceType<Toolkit["Box"]>, label: string, value: string) {
  list.child(new tk.Label().align("right").color(tk.foregroundColor(0.55)).text(label));
  list.child(new tk.Label().wordBreak("break-all").color(tk.foregroundColor(0.9)).text(value));
}

function sectionHeading(tk: Toolkit, text: string) {
  // Reproduces the classic `.yore-props-section`: 12px dim uppercase caption
  // with a top hairline + 4px top padding (SectionHeader's own default is a
  // 0.06em tracking + no border — override to the classic 0.05em + top rule).
  return new tk.SectionHeader(text).letterSpacing(0.05).padT(4).borderTop(tk.accentColor(0.2));
}

async function buildBody(
  entry: BuildEntry,
  { onRestore }: { onRestore?: () => void } = {},
  existing?: PropsBody,
) {
  const tk = await loadToolkit();
  const { Box, Label, Button } = tk;

  // Resolve async metadata before touching a mounted body, so a repaint keeps
  // showing the previous complete view until its replacement is ready.
  let detSection = null;
  if (entry.type === "file") {
    try {
      const { detectEntry } = await import("./type-detect.ts");
      detSection = (await detectEntry(entry))?.section || null;
    } catch {
      detSection = null;
    }
  }

  const root =
    existing ?? new Box().flexCol().gap(12).p(12).boxBorder().w("100%").h("100%").scrollY();
  if (existing) root.clearChildren();

  const head = new Box().flexRow().items("center").gap(10).padB(8).borderBottom(tk.accent(0.35));
  class EntryGlyph extends Box {
    constructor() {
      super();
      this.set("display", "contents");
      const glyph = createGlyph(glyphForEntry(entry), {
        isAlias: entry.type === "alias" || entry.type === "shortcut",
        isShared: entry.type === "folder" && isSharedPath(entry.path as string),
      });
      this.node.appendChild(glyph);
      // A plain file upgrades to its plugin/libmagic-detected icon; an alias
      // chases its target so an alias to a classic-Mac app / Windows executable
      // shows the target's real extracted icon (keeping the alias badge).
      upgradeGlyphWhenDetected(glyph, entry);
    }
  }
  head.child(new EntryGlyph());
  head.child(
    new Label()
      .size(16)
      .weight(500)
      .color(tk.foregroundColor(1))
      .wordBreak("break-word")
      .text(entry.label || entry.name || ""),
  );
  root.child(head);

  const inTrash = isInTrash(entry.path as string);

  const list = new Box().gridCols("max-content 1fr").columnGap(12).rowGap(4);
  if (inTrash && entry.originalPath) {
    addRow(tk, list, "Original Path", entry.originalPath);
  } else {
    addRow(tk, list, "Path", entry.path || "");
  }
  addRow(tk, list, "Type", entry.type || "");
  if (entry.type !== "folder") {
    const size = entrySize(entry);
    if (size != null) addRow(tk, list, "Size", formatBytes(size));
  }
  if (entry.target) addRow(tk, list, "Target", entry.target);
  if (entry.appId) addRow(tk, list, "App", entry.appId);
  if (entry.year) addRow(tk, list, "Year", String(entry.year));
  if (entry.modifiedAt) {
    addRow(tk, list, "Modified", new Date(entry.modifiedAt).toLocaleString());
  }
  root.child(list);

  // Plugin section: when the detection chain (type-detect.js — VFS
  // plugins first, libmagic fallback) knows more about this file, it may
  // supply a titled field section ("Classic Mac", "Windows Executable"…).
  // `covers` lists record keys the section already presents, so the
  // auto-Metadata block below doesn't duplicate them. Cached per record,
  // so the await is cheap on repaint.
  const covered = new Set(detSection?.covers || []);
  if (detSection && Object.keys(detSection.fields || {}).length) {
    root.child(sectionHeading(tk, detSection.title || "Details"));
    const sect = new Box().gridCols("max-content 1fr").columnGap(12).rowGap(4);
    for (const [label, value] of Object.entries(detSection.fields)) {
      addRow(tk, sect, label, value);
    }
    root.child(sect);
  }

  // Auto-metadata: every own field on the record that isn't already
  // shown in the File section above and isn't system bookkeeping. Drives
  // Stickies' x/y/w/h/color rows for free — and any future app's
  // record-level xattrs. Re-renders on followById fires from
  // showProperties below, so dragging a sticky updates its open Info
  // window live.
  const metaEntries = [];
  for (const key of Object.keys(entry)) {
    if (SYSTEM_FIELDS.has(key) || covered.has(key)) continue;
    const value = entry[key];
    if (value === undefined) continue;
    metaEntries.push([titleCase(key), formatValue(value)]);
  }
  if (metaEntries.length) {
    root.child(sectionHeading(tk, "Metadata"));
    const meta = new Box().gridCols("max-content 1fr").columnGap(12).rowGap(4);
    for (const [label, value] of metaEntries) addRow(tk, meta, label, value);
    root.child(meta);
  }

  if (inTrash) {
    const actions = new Box().flexRow().justify("end").padT(4);
    actions.child(
      new Button("Restore")
        .minW(0)
        // The classic `.yore-props-button` set `font: inherit` — the shorthand
        // also resets line-height to the inherited "normal" (not just
        // font-size), which is what makes the button 24px tall instead of
        // Button's own default 18px line-height (see gui-apps.md's "font:
        // inherit (the shorthand) recipe").
        .lineHeight("normal")
        .padX(10)
        .padY(4)
        .bg(tk.accentColor(0.08))
        .border(tk.accentColor(0.35))
        .hover((s) => s.bg(tk.accentColor(0.18)))
        .onClick(() => onRestore?.()),
    );
    root.child(actions);
  }

  return root;
}

function repaint(
  win: PropsWin,
  body: PropsBody,
  entry: PropsEntry,
  opts: { onRestore?: () => void },
) {
  void buildBody(entry, opts, body);
  win.setTitle((entry.label || entry.name || "Info").toUpperCase());
}

// Read the entry's bytes to learn its size when no cheap field carries it.
// Mutates `entry` in place (caches `_resolvedSize`) so subsequent repaints
// reuse it. Returns true if a size was resolved (caller repaints).
async function resolveSize(entry: PropsEntry) {
  if (!entry || entry.type === "folder") return false;
  if (entrySize(entry) != null) return false;
  try {
    const blob = await readBlob(entry.path as string);
    if (blob && typeof blob.size === "number") {
      entry._resolvedSize = blob.size;
      return true;
    }
  } catch {
    /* size stays unknown — no row */
  }
  return false;
}

export async function showProperties(entry: PropsEntry) {
  let currentEntry = entry;
  let bodyWidget: PropsBody | null = null;
  const onRestore = async () => {
    try {
      await restoreFromTrash(currentEntry.path as string);
    } catch (err) {
      console.error("[properties] restore failed:", err);
    }
  };
  const win = await mountWindow({
    app: "properties",
    title: "Info",
    // Utility window: no minimize, no maximize, no task button (it
    // lives only on the desktop). The `utility` flag also opts into
    // the compact titlebar styling in sdk/gui/window-surface.ts's FRAME_CSS.
    utility: true,
    noMinimize: true,
    noMaximize: true,
    noTaskButton: true,
    minWidth: 280,
    minHeight: 240,
    width: 360,
    height: 360,
    // This body is built entirely from sdk/gui toolkit widgets (Button's
    // hover/press wash), so it needs the layered base sheet the same way
    // js/dialog.js's toolkit-widget dialogs do — see that module's
    // `layeredBase` comment for the full rationale.
    layeredBase: true,
    body: async () => {
      bodyWidget = await buildBody(currentEntry, { onRestore });
      return bodyWidget;
    },
  });

  // mountWindow awaits the body builder before returning.
  if (!bodyWidget) return;
  const mountedBody = bodyWidget;

  // Resolve the byte size for entries that don't carry it cheaply (static
  // file:-backed bundles), then repaint the now-known Size row.
  if (await resolveSize(currentEntry)) repaint(win, mountedBody, currentEntry, { onRestore });

  // Listing-mount entries (synthesized 'listing:' ids) don't change
  // underneath us — no need to subscribe.
  if (!entry.id || (typeof entry.id === "string" && entry.id.startsWith("listing:"))) {
    return;
  }

  const unfollow = followById(entry.id, {
    onChange: async (fresh: unknown) => {
      if (!fresh) return;
      const next = fresh as PropsEntry;
      currentEntry = next;
      repaint(win, mountedBody, next, { onRestore });
      if (await resolveSize(next)) repaint(win, mountedBody, next, { onRestore });
    },
    onGone: () => closeWindow(win),
  });

  // Drop the subscription when the window leaves the desktop.
  win.onDisconnect(unfollow);
}
