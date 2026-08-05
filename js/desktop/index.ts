// Desktop icon renderer. Reads /Home/Desktop entries from the VFS,
// stamps a <yore-desktop-icon> for each, and re-renders on any change
// under that prefix (and on viewport resize). Subscribes once at init.
//
// Layout is section-based (see section-layout.js). The Trash owns a
// reserved band along the bottom; everything else lives in the main
// section. Icons with a saved {x, y} render there (free positioning,
// clamped out of the trash band); icons without one auto-flow down a
// column and wrap into a new column when the column reaches the band —
// so shrinking the window re-flows icons instead of overlapping Trash.
//
// Every icon — VFS entries and built-ins (PC, Home, Neighbors, Trash) — runs
// through the same renderDesktopIcon() so display/drag behave identically.
// The two sources differ only in how they produce an IconSpec (where the
// glyph comes from, what double-click does, what context-menu shows, where
// a dragged position persists to).
//
// Double-click goes through js/file-opener.js — see openEntry there
// for the full resolution order (alias → launch types → shortcut →
// creator → opens lookup).

import {
  list as vfsList,
  stat as vfsStat,
  patch as vfsPatch,
  resolveAlias,
  subscribe as vfsSubscribe,
  remove as vfsRemove,
  moveToTrash as vfsMoveToTrash,
  emptyTrash,
  isWritablePath,
  isSharedPath,
  isUserReadOnly,
} from "../vfs/index.ts";
import { openEntry as openFileEntry } from "../file-opener.ts";
import { isGameActive } from "../app-registry.ts";
import {
  createGlyph,
  glyphForEntry,
  glyphForPath,
  upgradeGlyphWhenDetected,
} from "../icon-glyph.ts";
import { wireDesktopIconDrag } from "./icon-drag.ts";
import { makeFolderDropTarget, DRAG_TYPE, readDragPaths } from "../drop-targets.ts";
import { wireTileBehaviors, wireMarquee, arrowKeyTileNav } from "../icon-tile.ts";
import { hostsEnabled, screenHost } from "../html-canvas.ts";
import { pushHandler, isTextInput } from "../keyboard.ts";
import { toggleHelp } from "../window-shortcuts.ts";
import { restoreWallpaper } from "./wallpaper.ts";
import { openIconMenu } from "../icon-menu.ts";
import { alertDialog } from "../dialog.ts";
import { workingArea } from "../window-manager/index.ts";
import { WINDOW_SEL } from "../window-manager/window-el.ts";
import { on as busOn } from "../bus.ts";
import { TOPIC_EDGE } from "../taskbar/edge.ts";
import { trashPosition, clampToMain, resolvePositions, ICON_W, ICON_H } from "./section-layout.ts";
import { dropOnFolder } from "../drop-action.ts";
import { dataTransferHasFiles, extractDropFiles, importDropFilesInto } from "../external-drop.ts";
import { openQuickLook, closeQuickLook, isQuickLookOpen } from "../quick-look.ts";
import { notify } from "../notify.ts";
import { MenuItem } from "../../sdk/gui/menu.ts";
import type { GlyphSpec } from "../icon-glyph.ts";

// The slice of a VFS entry the desktop reads (structural — vfsList's
// inferred union is looser than any single record type).
type DesktopEntry = {
  type?: string;
  path: string;
  target?: string;
  icon?: string;
  label?: string;
  name?: string;
  x?: number | null;
  y?: number | null;
  ordinal?: number;
};

type IconPos = { x: number; y: number };

// Normalized icon spec — see the adapter comment below for field docs.
type IconSpec = {
  id: string;
  name: string;
  glyph: GlyphSpec | null;
  entry?: DesktopEntry;
  isAlias: boolean;
  isShared?: boolean;
  isBuiltin: boolean;
  savedPos?: IconPos | null;
  position?: IconPos;
  fixed?: boolean;
  folderDropPath?: string | null;
  open: () => unknown;
  contextMenu: (cx: number, cy: number) => void;
  persistPosition?: (pos: IconPos) => unknown;
  onTrash?: null;
  onAcceptDrop?: (srcPath: string) => Promise<unknown>;
  isTrashItself: boolean;
};

// keyboard.ts's pushHandler signature is over-inferred from its many call
// sites — retype it structurally at the import seam.
const pushKeyHandler = pushHandler as unknown as (
  name: string,
  handler: (e: KeyboardEvent) => boolean,
) => () => void;

// Dynamic import: this module is statically imported by main.js (part of
// the pre-swControlled boot graph), so a static import of the .ts engine
// would break the first uncontrolled page load — see main.js's
// `swControlled` comment. openIconMenu (icon-menu.js, a .js module) does
// its own equivalent dynamic import internally.
function openContextMenu(x: number, y: number, items: MenuItem[]) {
  import("../../sdk/gui/menu.ts").then((m) => m.openContextMenu(x, y, items));
}

// ── Built-in icon positions ──────────────────────────────────────────
// PC and Trash live in the DOM only, never in the VFS. A user-dragged
// position lives in localStorage; absent one, the icon auto-flows into
// the main section like any unplaced file (see rerender()).

const BUILTIN_POS_KEY = "yore.desktop-builtin-positions";
function loadBuiltinPositions() {
  try {
    return JSON.parse(localStorage.getItem(BUILTIN_POS_KEY) as string) || {};
  } catch {
    return {};
  }
}
export function saveBuiltinPosition(id: string, pos: IconPos) {
  const all = loadBuiltinPositions();
  all[id] = pos;
  try {
    localStorage.setItem(BUILTIN_POS_KEY, JSON.stringify(all));
  } catch {
    /* private mode */
  }
}

let desktopEl: HTMLElement | null = null;

// Inset yore-desktop to the working area so icons (anchored top-right
// within it) stay clear of the taskbar wherever it's docked. The bar's
// WM strut defines the inset; the top-right anchor model then resolves
// against yore-desktop's box, which equals the working area.
function updateDesktopInset(area = workingArea()) {
  if (!desktopEl) return;
  const top = area.top;
  const left = area.left;
  const right = window.innerWidth - area.right;
  const bottom = window.innerHeight - area.bottom;
  desktopEl.style.inset = `${top}px ${right}px ${bottom}px ${left}px`;
}

function nameOf(entry: { label?: string; name?: string }) {
  return entry.label || entry.name || "";
}

// ── IconSpec adapters ────────────────────────────────────────────────
// A normalized shape so the renderer doesn't have to care where the
// icon came from. Shape:
//   id                stable selector value (path for VFS, 'pc'/'home'/'neighbors'/'trash' for builtins)
//   name              user-visible label
//   glyph             Pixelarticon class or null (null → mini-window fallback)
//   isAlias        true → arrow-overlay badge
//   isBuiltin        true → 'is-builtin' class + dataset.builtin
//   savedPos          { x, y } if the user has placed it (free position),
//                     else null → auto-flow into the next free main slot
//   position          { x, y } final render position (filled in by rerender)
//   fixed             bool — section-managed, not draggable (the Trash)
//   open()            double-click handler
//   contextMenu(x,y)  right-click handler
//   persistPosition({x, y})  drag-drop persistence
//   onTrash           optional — fires when dropped on the Trash icon
//   isTrashItself     bool — if true, no trash-self hit-testing

async function vfsEntryToSpec(entry: DesktopEntry): Promise<IconSpec> {
  // Aliases: chase the chain so the desktop tile shows the target's
  // glyph (Filer pin → folder, app pin → launcher icon, etc.). The
  // Trash gets a content-aware override since the icon flips when
  // there's something inside.
  let glyph: GlyphSpec | null = null;
  let isTrash = false;
  let resolvedTarget: Awaited<ReturnType<typeof resolveAlias>> | null = null;
  if (entry.type === "alias") {
    resolvedTarget = await resolveAlias(entry.path).catch(() => null);
    if (entry.target === "/Home/Trash") {
      const items = await vfsList("/Home/Trash").catch(() => []);
      glyph = items.length > 0 ? "px-trash-filled" : "px-trash";
      isTrash = true;
    } else {
      glyph = entry.icon || (await glyphForPath(entry.target as string));
    }
  } else {
    glyph = glyphForEntry(entry);
  }
  // Folder drop target: a desktop icon can accept dropped files when it
  // represents a folder, the underlying folder is writable, and it's not
  // the Trash (Trash has its own onTrash path with distinct semantics).
  let folderDropPath: string | null = null;
  if (!isTrash) {
    if (entry.type === "folder" && isWritablePath(entry.path) && !isUserReadOnly(entry.path)) {
      folderDropPath = entry.path;
    } else if (
      entry.type === "alias" &&
      resolvedTarget?.type === "folder" &&
      isWritablePath(resolvedTarget.path as string) &&
      !isUserReadOnly(resolvedTarget.path as string)
    ) {
      folderDropPath = resolvedTarget.path as string;
    }
  }
  return {
    id: entry.path,
    name: nameOf(entry),
    glyph,
    entry, // renderer upgrades generic file glyphs via libmagic detection
    isAlias: entry.type === "alias" || entry.type === "shortcut",
    isShared: entry.type === "folder" && isSharedPath(entry.path),
    isBuiltin: false,
    savedPos: entry.x != null && entry.y != null ? { x: entry.x, y: entry.y } : null,
    folderDropPath,
    open: () => openEntry(entry),
    contextMenu: (cx: number, cy: number) =>
      openIconMenu(cx, cy, entry, { onOpen: () => openEntry(entry) }),
    persistPosition: ({ x, y }: IconPos) =>
      vfsPatch(entry.path, { x, y }).catch((err: unknown) => {
        console.error("[desktop] persist position failed:", err);
      }),
    isTrashItself: isTrash,
  };
}

function showAboutPC() {
  alertDialog("Yore\n\n© 2026 Eric Butler", { title: "About Yore" });
}

async function pcSpec(): Promise<IconSpec> {
  const positions = loadBuiltinPositions();
  return {
    id: "yore-pc",
    name: "Yore Computer",
    glyph: "px-computer",
    isAlias: false,
    isBuiltin: true,
    savedPos: positions["yore-pc"] || null,
    open: () => openFileEntry({ type: "folder", path: "/" }),
    contextMenu: (cx: number, cy: number) =>
      openContextMenu(cx, cy, [
        { label: "Open", action: () => openFileEntry({ type: "folder", path: "/" }) },
        { separator: true },
        { label: "About", action: () => showAboutPC() },
      ]),
    persistPosition: ({ x, y }: IconPos) => saveBuiltinPosition("yore-pc", { x, y }),
    onTrash: null,
    isTrashItself: false,
  };
}

// Home is a built-in (like Yore Computer), not a VFS alias under /Home/Desktop — a
// Desktop-scoped alias showed up as a phantom "Home" whenever Filer
// browsed Desktop, and could be moved to /Home/Home.
async function homeSpec(): Promise<IconSpec> {
  const positions = loadBuiltinPositions();
  return {
    id: "home",
    name: "Home",
    glyph: "px-home",
    isAlias: false,
    isBuiltin: true,
    savedPos: positions.home || null,
    open: () => openFileEntry({ type: "folder", path: "/Home" }),
    contextMenu: (cx: number, cy: number) =>
      openContextMenu(cx, cy, [
        { label: "Open", action: () => openFileEntry({ type: "folder", path: "/Home" }) },
      ]),
    persistPosition: ({ x, y }: IconPos) => saveBuiltinPosition("home", { x, y }),
    onTrash: null,
    isTrashItself: false,
  };
}

async function trashSpec(): Promise<IconSpec> {
  const items = await vfsList("/Home/Trash").catch(() => []);
  const isEmpty = items.length === 0;
  const glyph = isEmpty ? "px-trash" : "px-trash-filled";
  return {
    id: "trash",
    name: "Trash",
    glyph,
    isAlias: false,
    isBuiltin: true,
    // Trash is its own bottom section — section-managed, never dragged.
    fixed: true,
    open: () => openFileEntry({ type: "folder", path: "/Home/Trash" }),
    contextMenu: (cx: number, cy: number) =>
      openContextMenu(cx, cy, [
        { label: "Open", action: () => openFileEntry({ type: "folder", path: "/Home/Trash" }) },
        { separator: true },
        { label: "Empty Trash", action: () => emptyTrash(), disabled: isEmpty },
      ]),
    onAcceptDrop: (srcPath: string) =>
      vfsMoveToTrash(srcPath).catch((err: unknown) => {
        // Read-only source (e.g. /Home/Library/Cards/Address Book —
        // owned by an app) can't be removed from its mount. Surface a
        // toast rather than silently failing.
        const name = srcPath.slice(srcPath.lastIndexOf("/") + 1) || srcPath;
        const e = err as { code?: string; message?: string } | null | undefined;
        const msg =
          e?.code === "EROFS"
            ? `Can't trash "${name}" — it's owned by an app.`
            : `Couldn't trash "${name}": ${e?.message || err}`;
        notify(msg);
        console.error("[desktop] moveToTrash failed:", err);
      }),
    isTrashItself: true,
  };
}

async function neighborsSpec(): Promise<IconSpec> {
  const positions = loadBuiltinPositions();
  // Lazily ask the network service to come online when the user opens
  // /Neighbors — without this they'd see an empty folder and have no way
  // to know they need to dial via the tray.
  const openNeighbors = async () => {
    try {
      const m = await import("../net-fs/bootstrap.ts");
      m.ensureNetworkForBrowse();
    } catch (e) {
      console.warn("[desktop] net-fs ensure failed:", e);
    }
    openFileEntry({ type: "folder", path: "/Neighbors" });
  };
  return {
    id: "neighbors",
    name: "Neighbors",
    glyph: "px-server",
    isAlias: false,
    isBuiltin: true,
    // Pre-rename saves used the "network" key; fall back so an existing
    // user's dragged position survives the Network → Neighbors rename.
    savedPos: positions.neighbors || positions.network || null,
    open: openNeighbors,
    contextMenu: (cx: number, cy: number) =>
      openContextMenu(cx, cy, [{ label: "Open", action: openNeighbors }]),
    persistPosition: ({ x, y }: IconPos) => saveBuiltinPosition("neighbors", { x, y }),
    onTrash: null,
    isTrashItself: false,
  };
}

// ── Shared renderer ──────────────────────────────────────────────────

function renderDesktopIcon(spec: IconSpec) {
  const icon = document.createElement("yore-desktop-icon");
  icon.dataset.id = spec.id;
  if (spec.isBuiltin) {
    icon.dataset.builtin = spec.id;
    icon.classList.add("is-builtin");
  } else {
    icon.dataset.path = spec.id;
  }
  // Position is resolved by rerender() (section layout: saved-and-clamped
  // for placed icons, an auto-flowed free slot otherwise).
  icon.style.right = spec.position!.x + "px";
  icon.style.top = spec.position!.y + "px";
  icon.title = spec.name;

  const glyphEl = createGlyph(spec.glyph, {
    className: "yore-desktop-glyph",
    isAlias: spec.isAlias,
    isShared: spec.isShared,
  });
  icon.appendChild(glyphEl);
  // Generic files upgrade to their libmagic-detected family icon in place
  // (VFS-backed specs only — built-ins carry no entry).
  if (spec.entry) upgradeGlyphWhenDetected(glyphEl, spec.entry);

  const label = document.createElement("div");
  label.className = "yore-desktop-name";
  label.dataset.role = "name";
  label.textContent = spec.name;
  icon.appendChild(label);

  // Shared click/dblclick/contextmenu wiring — right-click now
  // selects the icon before opening the menu (matches Filer).
  wireTileBehaviors(icon, desktopEl, {
    onOpen: () => spec.open(),
    onContextMenu: (e: { clientX: number; clientY: number }) =>
      spec.contextMenu(e.clientX, e.clientY),
  });

  // Source side: dragging the icon to reposition it within the main
  // section (clamped out of the trash band by the drag handler). The
  // Trash is fixed to its own section, so it gets no drag wiring. File
  // icons also carry their path so folder/Trash drop targets can move
  // them; built-ins (PC / Home / Neighbors) carry no path (reposition only).
  if (!spec.fixed) {
    wireDesktopIconDrag(icon, {
      srcPath: spec.isBuiltin ? null : spec.id,
      onReposition: spec.persistPosition,
    });
  }

  // Target side: dropping ON this icon, when it's a folder.
  if (spec.folderDropPath) {
    icon.dataset.folderDropPath = spec.folderDropPath;
    makeFolderDropTarget(
      icon,
      async (srcPaths: string[]) => {
        for (const sp of srcPaths) await dropOnFolder(sp, spec.folderDropPath!);
      },
      {
        accept: (sps: string[]) => sps.every((sp) => sp !== spec.id),
        onExternalDrop: async (dt: DataTransfer) => {
          const files = extractDropFiles(dt);
          if (files.length) await importDropFilesInto(files, spec.folderDropPath!);
        },
      },
    );
  }
  // Target side: Trash. Receives any dropped file and moves it to trash.
  if (spec.isTrashItself && spec.onAcceptDrop) {
    makeFolderDropTarget(
      icon,
      async (srcPaths: string[]) => {
        for (const sp of srcPaths) await spec.onAcceptDrop!(sp);
      },
      { dropEffect: "move" },
    );
  }
  return icon;
}

async function openEntry(entry: DesktopEntry) {
  try {
    await openFileEntry(entry);
  } catch (err) {
    const e = err as { code?: string; entry?: DesktopEntry } | null;
    if (e && e.code === "EBROKENALIAS") {
      showBrokenAliasToast(e.entry || entry);
      return;
    }
    throw err;
  }
}

// Resolve a desktop-icon element to a VFS entry (or a synthetic one for
// the built-ins) and hand it off to Quick Look. Built-ins are rendered
// as folder previews because their double-click action is to open a
// Filer at the corresponding path.
async function openQuickLookForIcon(iconEl: HTMLElement) {
  const builtin = iconEl.dataset.builtin;
  if (builtin === "yore-pc") {
    openQuickLook({
      type: "folder",
      name: "Yore Computer",
      label: "Yore Computer",
      path: "/",
      icon: "px-computer",
    });
    return;
  }
  if (builtin === "home") {
    openQuickLook({
      type: "folder",
      name: "Home",
      label: "Home",
      path: "/Home",
      icon: "px-home",
    });
    return;
  }
  if (builtin === "trash") {
    openQuickLook({
      type: "folder",
      name: "Trash",
      label: "Trash",
      path: "/Home/Trash",
      icon: "px-trash",
    });
    return;
  }
  if (builtin === "neighbors") {
    openQuickLook({
      type: "folder",
      name: "Neighbors",
      label: "Neighbors",
      path: "/Neighbors",
      icon: "px-server",
    });
    return;
  }
  const path = iconEl.dataset.path;
  if (!path) return;
  try {
    const entry = await vfsStat(path);
    if (entry) openQuickLook(entry);
  } catch (err) {
    console.warn("[desktop] quick-look stat failed:", err);
  }
}

function showBrokenAliasToast(entry: DesktopEntry) {
  notify(`"${nameOf(entry)}" could not be found.`, {
    timeout: 5000,
    actions: [
      {
        label: "Remove",
        onClick: () => {
          vfsRemove(entry.path).catch(() => {});
        },
      },
    ],
  });
}

// ── Rerender ─────────────────────────────────────────────────────────
// Concurrency: two subscriptions (Desktop + Trash) can fire nearly
// simultaneously during a moveToTrash (write→trash notify, remove→desktop
// notify). A generation counter guarantees only the most-recent run
// touches the DOM.
let rerenderGen = 0;
async function rerender() {
  if (!desktopEl) return;
  const myGen = ++rerenderGen;
  // Snapshot the current selection so a rerender triggered by a move /
  // reposition doesn't drop the user's multi-select. Restored by id
  // after re-mounting; icons that no longer exist (moved to trash etc.)
  // naturally fall out of the set.
  const selectedIds = new Set(
    [...desktopEl.querySelectorAll("yore-desktop-icon.is-selected")].map(
      (el) => (el as HTMLElement).dataset.id,
    ),
  );
  const entries = (await vfsList("/Home/Desktop")) as DesktopEntry[];
  if (myGen !== rerenderGen) return;

  // Stable order for auto-flowed icons (those without a saved position):
  // PC, then Neighbors, then files by seed `ordinal` (curated default
  // order), then by name. Placed icons keep their own spot regardless,
  // so their order here only affects the auto-flow sequence.
  entries.sort((a, b) => {
    const ao = a.ordinal ?? Infinity,
      bo = b.ordinal ?? Infinity;
    if (ao !== bo) return ao - bo;
    return nameOf(a).localeCompare(nameOf(b));
  });

  // Build all specs (built-ins + VFS entries) before touching the DOM.
  // Order: PC, Neighbors, Home, then seeded aliases/shortcuts by ordinal.
  const pc = await pcSpec();
  const neighbors = await neighborsSpec();
  const home = await homeSpec();
  const trash = await trashSpec();
  /** @type {IconSpec[]} */
  const mainSpecs: IconSpec[] = [pc, neighbors, home];
  for (const entry of entries) {
    // Skip a leftover VFS Home alias from pre-builtin seeds — the built-in
    // above is the sole Home tile. (Desktop seed v24 wipes it on upgrade;
    // this guards mid-session / reconcile races.)
    if (entry.type === "alias" && entry.name === "Home" && entry.target === "/Home") continue;
    mainSpecs.push(await vfsEntryToSpec(entry));
    if (myGen !== rerenderGen) return;
  }

  // ── Section layout ──────────────────────────────────────────────
  // Trash owns the bottom band; everything else is the main section.
  // resolvePositions honors each icon's saved position when it fits and
  // its cell is free, otherwise flows it down a column and wraps into a
  // new column. So a shrunken viewport (or two icons saved to the same
  // spot) re-flows the main section instead of piling icons up or
  // letting them collide with the Trash.
  const area = workingArea();
  updateDesktopInset(area);
  trash.position = trashPosition(area);
  const positions = resolvePositions(mainSpecs, area);
  mainSpecs.forEach((s, i) => {
    s.position = positions[i];
  });

  /** @type {IconSpec[]} */
  const specs: IconSpec[] = [...mainSpecs, trash];
  const nodes = specs.map(renderDesktopIcon);
  while (desktopEl.firstChild) desktopEl.removeChild(desktopEl.firstChild);
  for (const node of nodes) {
    if (selectedIds.has(node.dataset.id)) node.classList.add("is-selected");
    desktopEl.appendChild(node);
  }
}

export async function initDesktop() {
  // Dynamically imported (never a static top-level import of this .js file)
  // because sdk/gui/desktop.ts is a `.ts` module: a static top-level import
  // would pull it into this module's eagerly-loaded graph — js/desktop/
  // index.js is statically imported at the very top of main.js, BEFORE the
  // service worker is guaranteed to control the page (see main.js's
  // `swControlled` comment; sdk/gui/taskbar.ts's adoptTaskbarStyles() and
  // js/app-mount.js's doMountWindow take the identical dodge). A static
  // import here would reintroduce exactly that first-boot race.
  // initDesktop() itself only runs from startSession(), which main.js gates
  // on `await swControlled`, so the dynamic import is safe here — and it's
  // AWAITED (unlike the taskbar's fire-and-forget `.then()`) so no icon can
  // ever stamp before its styles land; initDesktop() already awaits the VFS
  // listing below, so this costs nothing extra.
  const { adoptDesktopStyles } = await import("../../sdk/gui/desktop.ts");
  adoptDesktopStyles();

  desktopEl = document.querySelector("yore-desktop") as HTMLElement | null;
  if (!desktopEl) return;
  // Kick the net-fs subsystem in the background. It waits for the
  // network to be online before doing anything, so this is cheap and
  // safe — once the user dials (via Buzz / the tray icon / the
  // Neighbors desktop icon below), the yore-netfs lobby joins and peers
  // populate /Neighbors.
  import("../net-fs/bootstrap.ts")
    .then((m) => m.start())
    .catch((e) => console.warn("[desktop] net-fs bootstrap failed:", e));
  // Same deal for the in-world web (net-web): joins its room once online so
  // Surf can discover peers' servers, and serves our own site if configured.
  import("../net-web/bootstrap.ts")
    .then((m) => m.start())
    .catch((e) => console.warn("[desktop] net-web bootstrap failed:", e));
  // Shell server (vnet telnet → pc ash; later P2P/SSH). Starts listening only
  // when Sharing → "Allow remote shell" is on.
  import("../shell-server/bootstrap.ts")
    .then((m) => m.start())
    .catch((e) => console.warn("[desktop] shell-server bootstrap failed:", e));
  import("../folder-sync/bootstrap.ts")
    .then((m) => m.start())
    .catch((e) => console.warn("[desktop] folder-sync bootstrap failed:", e));
  await rerender();
  // Re-inset + reflow when the taskbar is re-docked to another edge — the
  // working area changes shape, so icons must move clear of the bar. (A
  // viewport resize is already handled by the resize listener below.)
  busOn(TOPIC_EDGE, () => {
    updateDesktopInset();
    rerender();
  });
  // Clicks anywhere outside a desktop icon deselect the desktop's
  // selection. Document-level so clicking into a window also clears
  // (yore-desktop only sees its own empty area now).
  document.addEventListener("pointerdown", (e) => {
    if (!desktopEl) return;
    const tgt = e.target as HTMLElement;
    if (tgt.closest && tgt.closest("yore-desktop-icon")) return;
    desktopEl
      .querySelectorAll("yore-desktop-icon.is-selected")
      .forEach((el) => (el as HTMLElement).classList.remove("is-selected"));
  });

  // Drag-to-select on the bare desktop. Scoped to yore-desktop (which is
  // pointer-events:auto) so windows / taskbar / menus naturally own
  // their own pointerdowns by stacking above us — no chrome denylist
  // needed. Only desktop icons need to be skipped because they bubble
  // up to this same listener.
  //
  // appendTo: desktopEl traps the marquee div inside yore-desktop's
  // stacking context (root z=10). Windows live inside #content's
  // separate stacking context (also root z=10, later in DOM), so
  // anything in yore-desktop paints UNDER all windows regardless of
  // the marquee's local z-index. Appending to document.body would
  // put the marquee in the root context where any z-index > 10
  // paints over #content as a whole — i.e. over every window.
  // With permanent html-in-canvas hosts on, yore-desktop is pointer-events:
  // none (base-sheet.ts) — its full-viewport hit box would otherwise steal
  // clicks from the window hosts drawn into the same canvas — so it never
  // sees a pointerdown and the marquee simply never started. The screen
  // host IS the element that receives clicks on bare desktop, so trigger
  // there and start only when the canvas itself is the hit target: anything
  // drawn into it (windows, taskbar, icons) retargets to that subtree and
  // bubbles up with its own element as `target`.
  // (initDesktop runs BEFORE installDesktopHost, so the host canvas doesn't
  // exist yet — listen on the document and resolve it per event.)
  const hosted = hostsEnabled();
  wireMarquee({
    trigger: hosted ? document : desktopEl,
    appendTo: desktopEl,
    getTiles: () => [...desktopEl!.querySelectorAll("yore-desktop-icon")],
    shouldStart: (e: { target: unknown }) => {
      const tgt = e.target as HTMLElement;
      if (hosted) return !!tgt && tgt === screenHost();
      return !(tgt.closest && tgt.closest("yore-desktop-icon"));
    },
  });

  // Arrow keys move the selection between desktop icons — but only
  // when no window is active (otherwise the active app owns arrows),
  // no game toy is running (Snake/Chomp/etc. own arrows full-screen),
  // and no text input is focused. Low-priority pushHandler so app-
  // level handlers preempt.
  const navHandler = arrowKeyTileNav({
    getTiles: () => [...document.querySelectorAll("yore-desktop-icon")],
  });
  pushKeyHandler("desktop-icons", (e) => {
    if (document.querySelector(`${WINDOW_SEL}.active`)) return false;
    if (isGameActive()) return false;
    if (isTextInput(e)) return false;
    // ? (Shift+/) toggles the shortcut cheat-sheet. It lives HERE — in the
    // desktop's handler, behind the same no-active-window / no-game /
    // no-text-input guards as the rest of the desktop keys — so a `?`
    // typed into a terminal, game, or dialog never opens it.
    if (e.key === "?" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      toggleHelp();
      return true;
    }
    // Enter: open the selected desktop icon (same as double-click).
    if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      const sel = document.querySelector("yore-desktop-icon.is-selected") as
        | (HTMLElement & { _tileOpen?: () => void })
        | null;
      if (sel?._tileOpen) {
        sel._tileOpen();
        return true;
      }
      return false;
    }
    // Space: Quick Look the selected desktop icon. Built-ins (PC/Home/
    // Trash/Neighbors) get a synthetic folder/info entry; VFS icons resolve via
    // stat. If the panel is already open, Space dismisses (Quick Look's
    // own handler runs higher in the stack, but this guards against
    // races where focus skips it).
    if (
      (e.key === " " || e.code === "Space") &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey
    ) {
      if (isQuickLookOpen()) {
        closeQuickLook();
        return true;
      }
      const sel = document.querySelector("yore-desktop-icon.is-selected");
      if (!sel) return false;
      openQuickLookForIcon(sel as HTMLElement);
      return true;
    }
    const consumed = navHandler(e);
    if (consumed && isQuickLookOpen()) {
      const sel = document.querySelector("yore-desktop-icon.is-selected");
      if (sel) openQuickLookForIcon(sel as HTMLElement);
    }
    return consumed;
  });
  // The bare desktop accepts file drops: anything dragged onto empty
  // desktop area moves into /Home/Desktop and lands at the drop spot.
  // Desktop icons being repositioned (source already in /Home/Desktop)
  // are handled by the source's dragend handler — skip here.
  //
  // Listening on document because yore-desktop is pointer-events: none
  // (so the canvas behind it can receive clicks). Folder/Filer-grid
  // drop targets call stopPropagation, so our handler only fires when
  // the cursor was on bare desktop area.
  document.addEventListener("dragover", (ev) => {
    if (!ev.dataTransfer) return;
    const internal = ev.dataTransfer.types.includes(DRAG_TYPE);
    const external = dataTransferHasFiles(ev.dataTransfer);
    if (!internal && !external) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = internal ? "move" : "copy";
  });
  // Multi-drop stacks vertically from the cursor; single drops land
  // under the cursor. The position is clamped into the main section so a
  // drop near the bottom edge can't land in (or overlap) the trash band.
  const STACK_STEP = 40;
  const dropPosAt = (ev: DragEvent, i: number) =>
    clampToMain(
      {
        x: window.innerWidth - ev.clientX - ICON_W / 2,
        y: ev.clientY - ICON_H / 2 + i * STACK_STEP,
      },
      workingArea(),
    );
  const isOverChrome = (ev: DragEvent) => {
    const target = ev.target as HTMLElement;
    return !!(
      target.closest &&
      target.closest(`${WINDOW_SEL}, yore-taskbar, yore-start-menu, .yore-context-menu`)
    );
  };
  document.addEventListener("drop", (ev) => {
    if (!ev.dataTransfer) return;
    const internal = ev.dataTransfer.types.includes(DRAG_TYPE);
    const external = dataTransferHasFiles(ev.dataTransfer);
    if (!internal && !external) return;
    // Don't act if the cursor is over a window — user probably didn't
    // intend a desktop drop.
    if (isOverChrome(ev)) return;
    if (internal) {
      const srcPaths = readDragPaths(ev.dataTransfer).filter(
        (p: string) => p.slice(0, p.lastIndexOf("/")) !== "/Home/Desktop",
      );
      // Nothing to move (all sources already on desktop) → reposition path runs.
      if (!srcPaths.length) return;
      ev.preventDefault();
      ev.stopPropagation();
      // Stack multi-drops vertically from the cursor so they don't pile
      // onto a single cell. Single-path drops land at the cursor.
      (async () => {
        for (let i = 0; i < srcPaths.length; i++) {
          const srcPath = srcPaths[i];
          const name = srcPath.slice(srcPath.lastIndexOf("/") + 1);
          const dst = "/Home/Desktop/" + name;
          const pos = dropPosAt(ev, i);
          const moved = await dropOnFolder(srcPath, "/Home/Desktop");
          if (moved) {
            try {
              await vfsPatch(dst, pos);
            } catch (err) {
              console.warn("[desktop] drop position patch failed:", err);
            }
          }
        }
      })();
      return;
    }
    // External OS file drop. Import as blob records under /Home/Desktop
    // and position each at the drop spot (stacked vertically for multi).
    ev.preventDefault();
    ev.stopPropagation();
    (async () => {
      const files = extractDropFiles(ev.dataTransfer!);
      if (!files.length) return;
      const dstPaths = await importDropFilesInto(files, "/Home/Desktop");
      for (let i = 0; i < dstPaths.length; i++) {
        try {
          await vfsPatch(dstPaths[i], dropPosAt(ev, i));
        } catch (err) {
          console.warn("[desktop] external drop position patch failed:", err);
        }
      }
    })();
  });

  vfsSubscribe("/Home/Desktop", rerender);
  // Trash glyph + drop-target hit-testing depend on /Home/Trash contents.
  vfsSubscribe("/Home/Trash", rerender);
  // Re-render on viewport resize so icon positions get clamped back
  // into the visible area when the window shrinks.
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  window.addEventListener("resize", () => {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      rerender();
    }, 100);
  });
  await restoreWallpaper();
}
