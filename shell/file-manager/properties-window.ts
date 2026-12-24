// Properties window — small yore-window showing a label/value table of an
// entry's metadata. Replaces the old browser alert.
//
// Self-updating via followById: the window remembers the entry's
// inode id (not its path). When the file is renamed/moved/modified
// the helper fires and we re-fetch + repaint. When the file is
// deleted the window closes itself.
//
// Body is built from sdk/gui toolkit widgets (shell-migration epic #420,
// picker-family PR-A5) — sdk/platform/renderer/dom/styles/yore-properties.css is retired; every rule that
// survives lives as a fluent style call below. The toolkit is memoized and
// loaded only when a Properties window is opened.

import { aliasTarget, isAliasEntry } from "../../sdk/system/files/internal/alias-entry.ts";
import { isInTrash } from "../../sdk/system/files/internal/trash-path.ts";
import { Style } from "../../sdk/gui/internal/style.ts";
import { mountWindow } from "../../sdk/system/windows/mount.ts";
import type * as ToolkitModule from "../../sdk/gui/toolkit.ts";
import { restoreFromTrash, isSharedPath, readBlob, folder } from "../../sdk/system/files.ts";
import { closeWindow } from "../../sdk/system/windows.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import { glyphForEntry, upgradeGlyphSpecWhenDetected } from "../../sdk/system/icons.ts";
import type { Window } from "../../sdk/gui/toolkit.ts";
import { mountedEnvironmentOf } from "../../sdk/gui/environment.ts";
import {
  formatPropertyValue,
  isPropertiesEntry,
  titleCase,
  type PropertiesEntry,
} from "./properties-metadata.ts";

// mountWindow stamps setTitle on the renderer-owned frame; type it locally.
type PropsWin = Window;

type PropsEntry = PropertiesEntry;
type RestoreOptions = { onRestore?: () => Promise<void> };

type Toolkit = typeof ToolkitModule;
type PropsBody = InstanceType<Toolkit["Box"]>;

let toolkitPromise: Promise<Toolkit> | null = null;
function loadToolkit() {
  return (toolkitPromise ??= import("../../sdk/gui/toolkit.ts"));
}

const inTheTrash = (path: string | null | undefined) => isInTrash(path, folder("trash"));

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
  "linkId",
  "linkWritable",
]);

function formatBytes(n: number) {
  if (!n) return "0 bytes";
  if (n < 1024) return String(n) + (n === 1 ? " byte" : " bytes");
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
  return (n / (1024 * 1024 * 1024)).toFixed(2) + " GB";
}

// Best-effort byte count for an entry. OS-dropped files carry an explicit
// `size` (the VFS fills it in for any byte-backed file); inline records
// (notes, data-URL images) report their body length. Static `file:`-backed
// entries (bundled PDFs, etc.) carry none of
// these, so showProperties resolves their size by reading the blob and
// stashes it on `_resolvedSize` for the row below.
function entrySize(entry: PropsEntry) {
  if (typeof entry._resolvedSize === "number") return entry._resolvedSize;
  if (typeof entry.size === "number") return entry.size;
  if (typeof entry.body === "string") return entry.body.length;
  return null;
}

// Appends one label/value pair as two grid items (`list` is a
// `gridTracks([maxContentLength(), fr(1)])` Box — no row wrapper needed since the grid
// itself places children two-per-row in document order, the toolkit
// equivalent of the classic `.yore-props-row { display: contents }`).
function addRow(
  tk: Toolkit,
  list: InstanceType<Toolkit["Box"]>,
  label: string,
  value: string | undefined,
) {
  list.child(new tk.Text().align("right").foreground(tk.foregroundColor(0.55)).text(label));
  const cell = new tk.Text().wordBreak("break-all").foreground(tk.foregroundColor(0.9));
  if (value === undefined) {
    // JSON.stringify(function/Symbol) historically reaches Text.text(undefined)
    // and throws. Preserve that unsupported-value failure and the real receiver.
    // oxlint-disable-next-line typescript/unbound-method -- Reflect.apply supplies this exact cell as the original receiver.
    Reflect.apply(cell.text, cell, [value]);
  } else cell.text(value);
  list.child(cell);
}

function sectionHeading(tk: Toolkit, text: string) {
  // Reproduces the classic `.yore-props-section`: 12px dim uppercase caption
  // with a top hairline + 4px top padding (SectionHeader's own default is a
  // 0.06em tracking + no border — override to the classic 0.05em + top rule).
  return new tk.Text(text)
    .style("section")
    .letterSpacing(0.05)
    .padT(4)
    .borderTop(tk.accentColor(0.2));
}

async function buildBody(
  entry: PropsEntry,
  { onRestore }: RestoreOptions = {},
  existing?: PropsBody,
  canPublish: () => boolean = () => true,
) {
  const tk = await loadToolkit();
  const { Box, Text, Button, Icon } = tk;

  // Resolve async metadata before touching a mounted body, so a repaint keeps
  // showing the previous complete view until its replacement is ready.
  let detSection = null;
  if (entry.type === "file") {
    try {
      const { detectEntry } = await import("../../sdk/system/files/internal/type-detect.ts");
      detSection = (await detectEntry(entry))?.section || null;
    } catch {
      detSection = null;
    }
  }

  const root =
    existing ?? new Box().flexCol().gap(12).p(12).boxBorder().w("100%").h("100%").scrollY();
  if (!canPublish()) return root;
  if (existing) root.clearChildren();

  const head = new Box()
    .flexRow()
    .items("center")
    .gap(10)
    .padB(8)
    .borderBottom(tk.accentColor(0.35));
  const glyph = new Icon(glyphForEntry(entry), {
    box: 28,
    icon: 24,
    overlay: 12,
    overlayOffset: -2,
    badge: 9,
    accent: 0.85,
    isAlias: isAliasEntry(entry),
    isShared: entry.type === "folder" && typeof entry.path === "string" && isSharedPath(entry.path),
  });
  // A plain file upgrades to its plugin/libmagic-detected icon; an alias
  // chases its target so an alias to a classic-Mac app / Windows executable
  // shows the target's real extracted icon (keeping the alias badge).
  upgradeGlyphSpecWhenDetected(entry, (spec) => {
    if (canPublish() && glyph.lifecycle !== "disposed") glyph.spec(spec);
  });
  head.child(glyph);
  head.child(
    new Text()
      .size(16)
      .weight(500)
      .foreground(tk.foregroundColor(1))
      .wordBreak("break-word")
      .text(entry.label || entry.name || ""),
  );
  root.child(head);

  const inTrash = inTheTrash(entry.path);

  const list = new Box().gridTracks([tk.maxContentLength(), tk.fr(1)]).gaps(4, 12);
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
  const target = aliasTarget(entry) ?? entry.target;
  if (target) addRow(tk, list, "Target", target);
  if (entry.appId) addRow(tk, list, "App", entry.appId);
  if (entry.year) addRow(tk, list, "Year", String(entry.year));
  if (entry.modifiedAt) {
    addRow(tk, list, "Modified", dateTimeText(entry.modifiedAt));
  }
  root.child(list);

  // Plugin section: when the detection chain (type-detect.js — VFS
  // plugins first, libmagic fallback) knows more about this file, it may
  // supply a titled field section ("Classic Mac", "Windows Executable"…).
  // `covers` lists record keys the section already presents, so the
  // auto-Metadata block below doesn't duplicate them. Cached per record,
  // so the await is cheap on repaint.
  const covered = new Set(detSection?.covers || []);
  if (detSection && Object.keys(detSection.fields).length) {
    root.child(sectionHeading(tk, detSection.title || "Details"));
    const sect = new Box().gridTracks([tk.maxContentLength(), tk.fr(1)]).gaps(4, 12);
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
  const metaEntries: [string, string][] = [];
  for (const key of Object.keys(entry)) {
    if (SYSTEM_FIELDS.has(key) || covered.has(key)) continue;
    const value = entry[key];
    if (value === undefined) continue;
    const formatted = formatPropertyValue(value);
    if (formatted === undefined) continue;
    metaEntries.push([titleCase(key), formatted]);
  }
  if (metaEntries.length) {
    root.child(sectionHeading(tk, "Metadata"));
    const meta = new Box().gridTracks([tk.maxContentLength(), tk.fr(1)]).gaps(4, 12);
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
        .background(tk.accentColor(0.08))
        .border(tk.accentColor(0.35))
        .hover(new Style().background(tk.accentColor(0.18)))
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
  opts: RestoreOptions,
  canPublish: () => boolean,
) {
  const completion = buildBody(entry, opts, body, canPublish);
  win.title((entry.label || entry.name || "Info").toUpperCase());
  return completion;
}

// Read the entry's bytes to learn its size when no cheap field carries it.
// Mutates `entry` in place (caches `_resolvedSize`) so subsequent repaints
// reuse it. Returns true if a size was resolved (caller repaints).
async function resolveSize(entry: PropsEntry, canPublish: () => boolean) {
  if (entry.type === "folder" || typeof entry.path !== "string") return false;
  if (entrySize(entry) != null) return false;
  try {
    const blob = await readBlob(entry.path);
    if (canPublish()) {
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
  const readBodyWidget = () => bodyWidget;
  const onRestore = async () => {
    try {
      const path = currentEntry.path;
      if (typeof path === "string") await restoreFromTrash(path);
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
    // The DOM renderer supplies the universal layered base for this toolkit body.
    body: async () => {
      bodyWidget = await buildBody(currentEntry, { onRestore });
      return bodyWidget;
    },
  });

  // mountWindow awaits the body builder before returning.
  const mountedBody = readBodyWidget();
  if (!mountedBody) return;

  let live = true;
  let revision = 0;
  const isLive = () => live && win.lifecycle !== "disposed";
  win.own(() => {
    live = false;
    revision++;
  });
  // Capture the real owner before eager callbacks can close/reparent the window.
  const environment = mountedEnvironmentOf(win);
  const ownAction = (start: () => unknown): void => {
    const owner = environment;
    const completion = start();
    if (!(completion instanceof Promise)) return;
    if (owner) owner.retirement.own(completion);
    else
      void completion.catch((error: unknown) => {
        try {
          console.error("[properties] update failed:", error);
        } catch {
          /* A diagnostic failure cannot create another failed action. */
        }
      });
  };

  // Resolve the byte size for entries that don't carry it cheaply (static
  // file:-backed bundles), then repaint the now-known Size row.
  if (await resolveSize(currentEntry, isLive)) {
    await repaint(win, mountedBody, currentEntry, { onRestore }, isLive);
  }
  if (!isLive()) return;

  // Listing-mount entries are synthesized and do not change underneath us.
  if (!entry.id || entry.id.startsWith("listing:")) return;

  const unfollow = followById(browserVfs, entry.id, {
    onChange: (fresh: unknown) => {
      if (!isLive() || !isPropertiesEntry(fresh)) return;
      const next = fresh;
      currentEntry = next;
      const admittedRevision = ++revision;
      const canPublish = () => isLive() && revision === admittedRevision;
      ownAction(async () => {
        // Keep the original eager repaint/title/size-read order. Both jobs
        // start now; asynchronous publication requires this same revision.
        const paint = repaint(win, mountedBody, next, { onRestore }, canPublish);
        const size = resolveSize(next, canPublish);
        await paint;
        if (await size) await repaint(win, mountedBody, next, { onRestore }, canPublish);
      });
    },
    onGone: () => {
      if (!isLive()) return;
      revision++;
      ownAction(() => closeWindow(win));
    },
  });

  // Drop the subscription when the window leaves the desktop.
  win.own(unfollow);
}

import * as browserVfs from "../../sdk/system/files.ts";
import { dateTimeText } from "../../sdk/system/time-format.ts";
