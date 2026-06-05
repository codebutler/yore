// Desktop chrome compartment — inert reactive ElementSpec tree for the desktop
// icon layer + blueprint-grid wallpaper, loaded via loadChrome.
//
// Chrome() returns a full-viewport position:fixed Box (data-desktop) whose
// children are a reactive accessor driven by an `icons` signal. The host
// renderer's marker-insert reactive slot reconciles the list on each update
// (no DOM replaceChildren in the compartment). 0 DOM ops: no realize/
// document/withActiveCss import — all host interaction reaches through caps.
//
// Capabilities consumed:
//   pc-os/vfs      — stat/list/write/mkAlias/patch/remove/subscribe + extended:
//                    resolveAlias, isSharedPath, isWritablePath, isUserReadOnly,
//                    moveToTrash, emptyTrash
//   pc-os/storage  — getJson/setJson (built-in icon positions + seed version)
//   pc-os/menu     — openContextMenu (label-only rows, no icons per v1 parity)
//   pc-os/dialog   — alertDialog (About PC)
//   pc-os/pointer  — beginDrag (icon drag + rubber-band marquee gesture)
//   pc-os/visual   — mount({layer:'background'}) → grid wallpaper
//   pc-os/overlay  — toast (broken-alias + EROFS trash messages)
//   pc-os/theme    — isDark() for grid palette selection
//   pc-os/time     — frame() for grid animation loop
//   pc-os/keyboard — pushHandler('desktop-icons') for arrow-key nav + Enter;
//                    hasActiveWindow + isTextInput for the keyboard guard
//   pc-os/viewport — size() + onResize() — viewport dimensions (host-realm read)
//   pc-os/apps     — appsByKind('wallpaper') + launch + launchVisual/stopVisual
//                    + currentVisualId (desktop context menu Toys rows)
//                    + openUrl (link shortcuts → new tab)
import { Box, Text, Icon, DRAG_PATH_MIME, Marquee, marqueeRect, marqueeHits } from "pc-ui";
import type { BoxHandle, DragPayload, MarqueeRect, MarqueeTarget } from "pc-ui";
import { createSignal, createEffect } from "solid";
import {
  list,
  patch,
  remove,
  subscribe,
  resolveAlias,
  isSharedPath,
  isWritablePath,
  isUserReadOnly,
  moveToTrash,
  emptyTrash,
  downloadDescriptor,
} from "pc-os/vfs";
import { getJson as storageGet, setJson as storageSet } from "pc-os/storage";
import { openContextMenu } from "pc-os/menu";
import { alertDialog } from "pc-os/dialog";
import { beginDrag } from "pc-os/pointer";
import { mount as visualMount } from "pc-os/visual";
import { toast } from "pc-os/overlay";
import { isDark } from "pc-os/theme";
import { frame, timeout } from "pc-os/time";
import { pushHandler, hasActiveWindow, isTextInput } from "pc-os/keyboard";
import { size as viewportSize, onResize as viewportOnResize } from "pc-os/viewport";
import { appsByKind, launch as launchApp, launchVisual, stopVisual, currentVisualId, openUrl, deactivateWindows } from "pc-os/apps";
import {
  desktopIconStyle,
  desktopGlyphRecipe,
  DESKTOP_NAME_STYLE,
} from "./desktop-recipe.ts";
import {
  trashPosition,
  clampToMain,
  resolvePositions,
  type Area,
  type Pos,
} from "./desktop-layout.ts";
import { seedDesktop, reconcileDesktop } from "./desktop-seed.ts";

// ── Taskbar height strut ─────────────────────────────────────────────────────
// Mirrors TASKBAR_H from taskbar.tsx (28px). Avoids a cross-chrome import.
const TASKBAR_H = 28;

// ── Working area (viewport minus the taskbar strut) ──────────────────────────
// Reads viewport size via pc-os/viewport (host-realm bridge — globalThis.innerWidth/
// innerHeight are absent inside a SES compartment).
function workingArea(): Area {
  const vp = viewportSize();
  return {
    width: vp.width,
    height: Math.max(0, vp.height - TASKBAR_H),
  };
}

// ── Blueprint-grid wallpaper ─────────────────────────────────────────────────
// Mounts via pc-os/visual (no raw <canvas> in the compartment).
// Draws only minor (10px cell) lines — matching v1 canvas-grid.js exactly.
const CELL = 10;
const GRID_THEME = {
  light: { bg: "#e4ecf5", minor: [60, 110, 180], minorA: 0.12 },
  dark:  { bg: "#070e1a", minor: [70, 145, 230], minorA: 0.09 },
};
function rgba(c: number[], a: number): string {
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
}

// Whether the grid surface is currently mounted (live). Set false when another
// wallpaper displaces it via the visual-manager mutual exclusion; set true when
// remountGrid() re-establishes it. Guards against double-mounts.
let gridMounted = false;
// Stored onResize callback so remountGrid can pass the same hook.
let gridOnResize: (() => void) | null = null;

// Mount (or re-mount) the blueprint grid. Safe to call multiple times: the
// guard prevents double-mounting. The grid is intentionally NOT a visual-kind
// app — it is the persistent desktop background and must survive wallpaper
// stop/start cycles. When a wallpaper displaces the grid (visual-manager
// mutual exclusion), remountGrid() re-establishes it.
function mountGrid(onResize: () => void): void {
  if (gridMounted) return;
  gridMounted = true;
  gridOnResize = onResize;

  const surface = visualMount({ layer: "background" });

  function draw(): void {
    surface.redraw((s) => {
      const { w: W, h: H } = surface.getSize();
      const dark = isDark();
      const c = dark ? GRID_THEME.dark : GRID_THEME.light;
      const cols = Math.ceil(W / CELL) + 1;
      const rows = Math.ceil(H / CELL) + 1;
      s.fillStyle = c.bg;
      s.fillRect(0, 0, W, H);
      s.strokeStyle = rgba(c.minor, c.minorA);
      s.lineWidth = 0.5;
      s.beginPath();
      for (let x = 0; x <= cols; x++) {
        s.moveTo(x * CELL + 0.5, 0);
        s.lineTo(x * CELL + 0.5, H);
      }
      for (let y = 0; y <= rows; y++) {
        s.moveTo(0, y * CELL + 0.5);
        s.lineTo(W, y * CELL + 0.5);
      }
      s.stroke();
    });
  }

  draw();
  surface.onResize(() => { draw(); onResize(); });
  frame(() => draw());
}

// Re-mount the grid after a wallpaper stop. Called by the "None" Toys action
// so the blueprint background is restored whenever the user clears the wallpaper
// — matching v1's canvas-grid.js persistent base layer behaviour.
function remountGrid(): void {
  gridMounted = false;
  if (gridOnResize) mountGrid(gridOnResize);
}

// ── Built-in icon saved positions (pc-os/storage) ────────────────────────────
const BUILTIN_POS_KEY = "desktop-builtin-positions";

function loadBuiltinPositions(): Record<string, Pos> {
  try {
    const raw = storageGet<Record<string, Pos>>(BUILTIN_POS_KEY);
    return raw ?? {};
  } catch {
    return {};
  }
}

function saveBuiltinPosition(id: string, pos: Pos): void {
  const all = loadBuiltinPositions();
  all[id] = pos;
  try {
    storageSet(BUILTIN_POS_KEY, all);
  } catch {
    /* ignore */
  }
}

// ── Icon spec ─────────────────────────────────────────────────────────────────
// Normalized shape the renderer consumes — built-ins and VFS entries map to it.
interface IconSpec {
  id: string;
  name: string;
  glyph: string | null;
  isAlias: boolean;
  isShared: boolean;
  isBuiltin: boolean;
  fixed: boolean;
  savedPos: Pos | null;
  srcPath: string | null;
  pos: Pos;
  open: () => void;
  contextMenu: (x: number, y: number) => void;
  persistPosition?: (pos: Pos) => void;
  onAcceptDrop?: (srcPath: string) => void;
}

interface VfsEntry {
  path: string;
  name?: string;
  label?: string;
  type?: string;
  target?: string;
  icon?: string;
  ordinal?: number;
  x?: number;
  y?: number;
}

function nameOf(entry: VfsEntry): string {
  return entry.label || entry.name || "";
}

function strProp(v: unknown, key: string): string | undefined {
  if (v !== null && typeof v === "object" && key in v) {
    // oxlint-disable-next-line typescript/consistent-type-assertions
    const rec = v as Record<string, unknown>;
    const out = rec[key];
    return typeof out === "string" ? out : undefined;
  }
  return undefined;
}
function errCode(err: unknown): string | undefined {
  return strProp(err, "code");
}
function errMessage(err: unknown): string {
  if (err !== null && typeof err === "object" && "message" in err) {
    const msg = strProp(err, "message");
    return msg ?? String(err);
  }
  return String(err);
}

// Open the v2 Filer. Opening at a specific subpath is DEFERRED:
// no host→app launch-intent channel in the documented surface yet
// (backlog: filer-launch-path).
const FILER_SUBPATH_NOTE =
  "opening Filer at a specific subpath needs a host→app launch-intent channel " +
  "(not in the documented surface); Filer opens at / for now";

function openFiler(intendedPath: string): void {
  if (intendedPath !== "/") console.info(`[desktop] open Filer at "${intendedPath}" → ${FILER_SUBPATH_NOTE}`);
  launchApp("filer");
}

// ── Built-in specs ────────────────────────────────────────────────────────────

function pcSpec(): IconSpec {
  const open = (): void => openFiler("/");
  return {
    id: "pc",
    name: "PC",
    glyph: "px-computer",
    isAlias: false,
    isShared: false,
    isBuiltin: true,
    fixed: false,
    savedPos: loadBuiltinPositions().pc ?? null,
    srcPath: null,
    pos: { x: 0, y: 0 },
    open,
    contextMenu: (x, y) =>
      openContextMenu(x, y, [
        { label: "Open", onSelect: open },
        { separator: true },
        { label: "About", onSelect: () => void alertDialog("PC\n\n© 2026 Eric Butler", { title: "About PC" }) },
      ]),
    persistPosition: (pos) => saveBuiltinPosition("pc", pos),
  };
}

function networkSpec(): IconSpec {
  const open = (): void => openFiler("/Network");
  return {
    id: "network",
    name: "Network",
    glyph: "px-server",
    isAlias: false,
    isShared: false,
    isBuiltin: true,
    fixed: false,
    savedPos: loadBuiltinPositions().network ?? null,
    srcPath: null,
    pos: { x: 0, y: 0 },
    open,
    contextMenu: (x, y) => openContextMenu(x, y, [{ label: "Open", onSelect: open }]),
    persistPosition: (pos) => saveBuiltinPosition("network", pos),
  };
}

async function trashSpec(): Promise<IconSpec> {
  // Content-aware glyph: empty vs filled.
  const items: unknown[] = await list("/Home/Trash").catch((err: unknown) => {
    console.error("[desktop] vfs.list failed for /Home/Trash:", err);
    return [];
  });
  const isEmpty = items.length === 0;
  const open = (): void => openFiler("/Home/Trash");
  return {
    id: "trash",
    name: "Trash",
    glyph: isEmpty ? "px-trash" : "px-trash-filled",
    isAlias: false,
    isShared: false,
    isBuiltin: true,
    fixed: true,
    savedPos: null,
    srcPath: null,
    pos: { x: 0, y: 0 },
    open,
    contextMenu: (x, y) =>
      openContextMenu(x, y, [
        { label: "Open", onSelect: open },
        { separator: true },
        { label: "Empty Trash", disabled: isEmpty, onSelect: () => void emptyTrash() },
      ]),
    onAcceptDrop: (srcPath) => {
      Promise.resolve(moveToTrash(srcPath)).catch((err: unknown) => {
        const base = srcPath.slice(srcPath.lastIndexOf("/") + 1) || srcPath;
        const msg =
          errCode(err) === "EROFS"
            ? `Can't trash "${base}" — it's owned by an app.`
            : `Couldn't trash "${base}": ${errMessage(err)}`;
        toast({ text: msg, durationMs: 4000 });
        console.error("[desktop] moveToTrash failed:", err);
      });
    },
  };
}

async function vfsEntrySpec(entry: VfsEntry): Promise<IconSpec> {
  let glyph: string | null;
  let resolvedTarget: unknown = null;
  if (entry.type === "alias") {
    resolvedTarget = await resolveAlias(entry.path).catch(() => null);
    glyph = entry.icon || strProp(resolvedTarget, "icon") || null;
  } else {
    glyph = entry.icon || null;
  }
  const name = nameOf(entry);

  let open: () => void;
  if (entry.type === "shortcut" && typeof entry.target === "string" && /^https?:/.test(entry.target)) {
    // Link shortcut → open in a new browser tab via the pc-os/apps.openUrl cap
    // (the compartment has no window.open; the host bridges it).
    const url = entry.target;
    open = () => openUrl(url);
  } else if (entry.type === "alias" && entry.target === "/Home") {
    open = () => openFiler("/Home");
  } else {
    const target = entry.target ?? "(unknown)";
    open = () => console.info(`[desktop] "${name}" → ${target} not launchable yet`);
  }

  const open2 = (): void => {
    if (entry.type === "alias" && !resolvedTarget && entry.target !== "/Home") {
      showBrokenAliasToast(entry);
      return;
    }
    open();
  };

  const canTrash = isWritablePath(entry.path) && !isUserReadOnly(entry.path);

  return {
    id: entry.path,
    name,
    glyph,
    isAlias: entry.type === "alias" || entry.type === "shortcut",
    isShared: entry.type === "folder" && isSharedPath(entry.path),
    isBuiltin: false,
    fixed: false,
    savedPos: entry.x != null && entry.y != null ? { x: entry.x, y: entry.y } : null,
    srcPath: entry.path,
    pos: { x: 0, y: 0 },
    open: open2,
    contextMenu: (x, y) =>
      openContextMenu(x, y, [
        { label: "Open", onSelect: open2 },
        { separator: true },
        {
          label: "Move to Trash",
          disabled: !canTrash,
          onSelect: () =>
            void Promise.resolve(moveToTrash(entry.path)).catch((err: unknown) => {
              console.error("[desktop] moveToTrash failed:", err);
            }),
        },
      ]),
    persistPosition: (pos) =>
      void Promise.resolve(patch(entry.path, { x: pos.x, y: pos.y })).catch((err: unknown) => {
        console.error("[desktop] persist position failed:", err);
      }),
  };
}

// ── Toasts ────────────────────────────────────────────────────────────────────

function showBrokenAliasToast(entry: VfsEntry): void {
  toast({
    text: `"${nameOf(entry)}" could not be found.`,
    durationMs: 5000,
    action: {
      label: "Remove",
      onAction: () => {
        void Promise.resolve(remove(entry.path)).catch(() => {});
      },
    },
  });
}

// ── Desktop context menu ──────────────────────────────────────────────────────
// v1 desktop/context-menu.js shows a "Toys ▸" submenu flyout and a "New ▸"
// flyout. Nested flyouts are DEFERRED (menu-host has no nested flyout yet,
// backlog: desktop-submenu). Toys rows are flattened to a top-level list under
// a "Toys" section header (non-interactive caption). "New ▸" is absent
// (backlog: shell-new-menu).
function openDesktopContextMenu(x: number, y: number): void {
  const active = currentVisualId();
  const wallpapers = appsByKind("wallpaper")
    .slice()
    .sort((a, b) => (a.label ?? a.title).localeCompare(b.label ?? b.title));

  const items = [
    {
      label: "None",
      current: active === null || active === "" || active === "chrome-desktop",
      onSelect: () => {
        stopVisual();
        // Re-establish the blueprint grid: the visual-manager mutual-exclusion
        // removes the grid canvas when a wallpaper launches. The grid is a
        // persistent base layer (v1 canvas-grid.js) and must be re-mounted here.
        remountGrid();
      },
    },
    ...wallpapers.map((w) => ({
      label: w.label ?? w.title,
      current: active === w.id,
      onSelect: () => void launchVisual(w.id, "wallpaper").catch((err: unknown) => {
        console.error(`[desktop] launchVisual("${w.id}") failed:`, err);
      }),
    })),
  ];
  openContextMenu(x, y, [{ header: "Toys" }, ...items]);
}

// ── DesktopGlyph component ────────────────────────────────────────────────────

function DesktopGlyph(props: { glyph: string | null; isAlias: boolean; isShared: boolean }) {
  const g = desktopGlyphRecipe();
  return (
    <Box style={g.wrap}>
      {props.glyph ? <Icon name={props.glyph} size={28} /> : <Box style={g.fallback} />}
      {props.isAlias ? <Box style={g.alias} /> : props.isShared ? <Box style={g.shared} /> : null}
    </Box>
  );
}

// ── Selection state ───────────────────────────────────────────────────────────
// Per-icon reactive signal: true = selected. Stored by icon id so rerenderIcons
// can carry selection across rerender by preserving matching ids.
type SelectionMap = Map<string, ReturnType<typeof createSignal<boolean>>>;
let selectionMap: SelectionMap = new Map();

function getOrCreateSelectedSignal(id: string): ReturnType<typeof createSignal<boolean>> {
  let sig = selectionMap.get(id);
  if (!sig) {
    sig = createSignal(false);
    selectionMap.set(id, sig);
  }
  return sig;
}

function setSelected(id: string, val: boolean): void {
  const sig = selectionMap.get(id);
  if (sig) sig[1](val);
}

function clearAllSelection(): void {
  for (const [, sig] of selectionMap) sig[1](false);
}

function selectOnly(id: string): void {
  for (const [otherId, sig] of selectionMap) sig[1](otherId === id);
}

function selectedIds(): string[] {
  const result: string[] = [];
  for (const [id, sig] of selectionMap) {
    if (sig[0]()) result.push(id);
  }
  return result;
}

// ── Icon controllers (for marquee + keyboard rects) ───────────────────────────
// Maps icon id → BoxHandle so marquee + keyboard nav can read rects.
const iconControllers = new Map<string, BoxHandle>();

// The active rubber-band rect (null = no gesture). Rendered by the <Marquee>
// widget in the desktop scene, so the band lives in the desktop's local stacking
// context (under all windows, per v1) — not a body-level float. Module-level: the
// desktop is a singleton compartment + the gesture wiring lives at module scope.
const [bandRect, setBandRect] = createSignal<MarqueeRect | null>(null);

// ── DesktopIcon component ─────────────────────────────────────────────────────
// `getPos` is a reactive accessor returning the current right/top position.
// Its thunks are embedded in the style object so the renderer resolves them
// reactively (renderer.ts resolveStyle evaluates `() => value` thunks each
// realize pass; insert re-renders when the reactive source fires).

function DesktopIcon(props: {
  spec: IconSpec;
  getPos: () => Pos;
  getSelected: () => boolean;
}) {
  const { spec, getPos, getSelected } = props;
  // A non-fixed icon is HTML5-draggable (reposition + folder/Trash drop +
  // drag-out). A drop target (Trash now; folders later) accepts dragged paths.
  const draggable = !spec.fixed;
  const isDropTarget = typeof spec.onAcceptDrop === "function";

  return (
    <Box
      role="button"
      tabIndex={0}
      style={{
        ...desktopIconStyle,
        left: "auto",
      }}
      data-desktop-icon={spec.id}
      data-builtin={spec.isBuiltin ? spec.id : undefined}
      draggable={draggable}
      onDragStart={draggable ? (payload: DragPayload, point: { x: number; y: number }) => onIconDragStart(spec.id, payload, point) : undefined}
      onDragEnd={draggable ? onIconDragEnd : undefined}
      onDragOver={isDropTarget ? (payload: DragPayload) => { if (payload.hasType(DRAG_MIME)) payload.dropEffect = "move"; } : undefined}
      onDrop={isDropTarget ? (payload: DragPayload) => {
        for (const sp of dragPaths(payload)) spec.onAcceptDrop?.(sp);
        // Consume the drag so the bubbled desktop-background drop won't ALSO
        // reposition the (now-moved) icons.
        endIconDrag();
      } : undefined}
      controllerRef={(ctrl: BoxHandle) => {
        iconControllers.set(spec.id, ctrl);
        // Reactively apply position + selection state via createEffect so signal
        // changes (drag moves, marquee select) update the element imperatively
        // without a full icons-list re-render. Position is NOT in the static spec
        // to avoid the icons() accessor tracking getPos() and triggering a full
        // list re-render on every drag move.
        createEffect(() => {
          const pos = getPos();
          ctrl.setStyle("right", `${pos.x}px`);
          ctrl.setStyle("top", `${pos.y}px`);
        });
        createEffect(() => {
          const sel = getSelected();
          if (sel) {
            ctrl.setStyle("background", "rgb(var(--c-accent) / 0.18)");
            ctrl.setStyle("outline", "1px dashed rgb(var(--c-accent) / 0.55)");
            ctrl.setAttribute("data-selected", "");
          } else {
            ctrl.setStyle("background", "");
            ctrl.setStyle("outline", "");
            ctrl.setAttribute("data-selected", null);
          }
        });
      }}
      onClick={(e: { stopPropagation(): void }) => {
        e.stopPropagation();
        selectOnly(spec.id);
      }}
      onDoubleClick={(e: { preventDefault(): void }) => {
        e.preventDefault();
        selectOnly(spec.id);
        spec.open();
      }}
      onContextMenu={(e: { preventDefault(): void; stopPropagation(): void; clientX: number; clientY: number }) => {
        e.preventDefault();
        e.stopPropagation();
        selectOnly(spec.id);
        spec.contextMenu(e.clientX, e.clientY);
      }}
      // Prepare the native drag-OUT descriptor ahead of a possible drag (reading
      // the file's bytes into a blob URL is async; dragstart's setData is sync).
      onPointerEnter={() => prepDragOut(spec.srcPath)}
      onPointerDown={(e: { button: number; stopPropagation(): void }) => {
        // Stop the layer's marquee from starting on an icon press. Selection is
        // handled by onClick; the drag itself is native (draggable + onDragStart).
        if (e.button !== 0) return;
        e.stopPropagation();
        prepDragOut(spec.srcPath); // fallback prep if the pointer never entered (e.g. touch)
      }}
    >
      <DesktopGlyph glyph={spec.glyph} isAlias={spec.isAlias} isShared={spec.isShared} />
      <Text style={DESKTOP_NAME_STYLE}>{spec.name}</Text>
    </Box>
  );
}

// ── Drag and marquee ──────────────────────────────────────────────────────────

const DRAG_GRID = 40;

function snapGrid(v: number): number {
  return Math.round(v / DRAG_GRID) * DRAG_GRID;
}

// Current icon positions by id (right/top anchor). Plain values for math;
// updated during drag and after rerender.
let iconPositions = new Map<string, Pos>();
// Per-icon reactive position signal so drag onMove can update the rendered
// position without a full icons-signal update (avoids re-rendering the whole list).
type PosSignal = [() => Pos, (p: Pos) => void];
const iconPosSignals = new Map<string, PosSignal>();
// Current icon specs by id for drag callbacks.
let iconSpecsById = new Map<string, IconSpec>();

// Internal drag mime (DRAG_PATH_MIME from pc-ui): "\n"-joined VFS paths of the
// dragged icons — folder/Trash drop targets read these back. Built-ins
// (PC/Network) carry no path, so they reposition only.
const DRAG_MIME = DRAG_PATH_MIME;

// Drag state captured at dragstart, read at dragend. The desktop is a singleton
// compartment, so module-level mutable drag state matches the existing
// iconPositions/iconControllers maps above. Only one icon-drag is ever in flight.
interface IconDragState {
  ids: string[];
  grabX: number;
  grabY: number;
  width: number;
  startPos: Pos;
  multiStarts: Map<string, Pos>;
  isMulti: boolean;
}
let iconDragState: IconDragState | null = null;

// Cache of prepared native drag-OUT descriptors ("<mime>:<name>:<blob-url>") by
// VFS path. Reading a file's bytes into a blob URL is async, but dragstart's
// setData("DownloadURL", …) must be synchronous — so we prepare on pointerenter /
// pointerdown (before the drag begins) and read the cached descriptor at
// dragstart. Matches v1 drop-targets.js prepareDragOut.
const dragOutDescriptors = new Map<string, string>();
function prepDragOut(path: string | null): void {
  if (!path || dragOutDescriptors.has(path)) return;
  void downloadDescriptor(path)
    .then((desc) => { if (desc) dragOutDescriptors.set(path, desc); })
    .catch(() => { /* non-file / unreadable — internal drag still works */ });
}

// HTML5 dragstart on a desktop icon: select it if needed, capture the grab
// offset + (multi-)selection positions, write the dragged paths so folder/Trash
// targets can move them, and dim the in-flight icons (v1's ghost treatment).
function onIconDragStart(id: string, payload: DragPayload, point: { x: number; y: number }): void {
  const ctrl = iconControllers.get(id);
  const spec = iconSpecsById.get(id);
  if (!ctrl || !spec || spec.fixed) return;
  if (!selectedIds().includes(id)) selectOnly(id);

  const selected = selectedIds();
  const isMulti = selected.includes(id) && selected.length > 1;
  const dragIds = (isMulti ? selected : [id]).filter((sid) => !iconSpecsById.get(sid)?.fixed);
  const multiStarts = new Map<string, Pos>();
  for (const sid of dragIds) {
    const pos = iconPositions.get(sid);
    if (pos) multiStarts.set(sid, { ...pos });
  }
  const rect = ctrl.getBoundingClientRect();
  iconDragState = {
    ids: dragIds,
    grabX: point.x - rect.left,
    grabY: point.y - rect.top,
    width: rect.width,
    startPos: iconPositions.get(id) ?? { x: 0, y: 0 },
    multiStarts,
    isMulti,
  };

  const paths = dragIds
    .map((sid) => iconSpecsById.get(sid)?.srcPath)
    .filter((p): p is string => typeof p === "string" && p.length > 0);
  if (paths.length) payload.setData(DRAG_MIME, paths.join("\n"));
  // Native drag-OUT: attach the lead icon's prepared DownloadURL (a single-file
  // descriptor — the OS drag-out protocol carries one file). Present only if the
  // hover/pointerdown prep resolved; absent for aliases/folders/unreadable files.
  const leadPath = iconSpecsById.get(id)?.srcPath;
  const descriptor = leadPath ? dragOutDescriptors.get(leadPath) : undefined;
  if (descriptor) payload.setData("DownloadURL", descriptor);
  payload.effectAllowed = "all";

  for (const sid of dragIds) iconControllers.get(sid)?.setStyle("opacity", "0.4");
}

// Clear the in-flight drag (restore icon opacity + drop the captured state).
// Whichever handler resolves the drop calls this; the desktop/Trash drop targets
// also call it because the browser's dragend (the natural cleanup point) fires on
// the source AFTER the target's drop — and a co-realm drop target nulling the
// state first is exactly how we stop a Trash drop from ALSO repositioning.
function endIconDrag(): void {
  if (!iconDragState) return;
  for (const sid of iconDragState.ids) iconControllers.get(sid)?.setStyle("opacity", "");
  iconDragState = null;
}

function onIconDragEnd(): void {
  endIconDrag();
}

// Reposition the dragged icon(s) so the lead lands at the drop point. Called from
// the desktop background's onDrop (the drop event reliably carries the release
// point; the source-side dragend does not in every engine). Math mirrors v1
// icon-drag.js: the icon uses a top-RIGHT anchor, so right = innerWidth - x +
// grab - width. No-op once the state was consumed (e.g. a Trash drop ran first).
function repositionIconsTo(point: { x: number; y: number }): void {
  const st = iconDragState;
  if (!st) return;
  const area = workingArea();
  const newRight = Math.max(0, snapGrid(viewportSize().width - point.x + st.grabX - st.width));
  const newTop = Math.max(0, snapGrid(point.y - st.grabY));

  if (st.isMulti) {
    const deltaRight = newRight - st.startPos.x;
    const deltaTop = newTop - st.startPos.y;
    for (const [sid, start] of st.multiStarts) {
      const s = iconSpecsById.get(sid);
      if (!s || s.fixed) continue;
      const pos = clampToMain({ x: start.x + deltaRight, y: start.y + deltaTop }, area);
      iconPositions.set(sid, pos);
      iconPosSignals.get(sid)?.[1](pos);
      s.persistPosition?.(pos);
    }
  } else {
    const sid = st.ids[0];
    const pos = clampToMain({ x: newRight, y: newTop }, area);
    iconPositions.set(sid, pos);
    iconPosSignals.get(sid)?.[1](pos);
    iconSpecsById.get(sid)?.persistPosition?.(pos);
  }
}

// Read the dragged VFS paths from a drop payload (multi = "\n"-joined).
function dragPaths(payload: DragPayload): string[] {
  return payload.getData(DRAG_MIME)?.split("\n").filter(Boolean) ?? [];
}

// Place freshly-imported OS files near the drop point (stacked) so they don't
// pile on the auto-layout origin — v1 positions imported files at the cursor.
// `x` is the RIGHT offset (the desktop's anchor model).
const IMPORT_STACK_STEP = 40;
function placeImported(paths: string[], point: { x: number; y: number }): void {
  const area = workingArea();
  paths.forEach((path, i) => {
    const pos = clampToMain(
      {
        x: Math.max(0, snapGrid(viewportSize().width - point.x)),
        y: Math.max(0, snapGrid(point.y + i * IMPORT_STACK_STEP)),
      },
      area,
    );
    void Promise.resolve(patch(path, { x: pos.x, y: pos.y })).catch((err: unknown) => {
      console.error("[desktop] place imported file failed", err);
    });
  });
}

// The marquee grid snap (CSS px) — the band corners snap to the 10px desktop cell
// grid (v1 snapCell). The raw drag point stays unsnapped (snapPx:0 on beginDrag);
// marqueeRect snaps both corners.
const MARQUEE_SNAP = 10;

// Read every icon's current rect as a marquee hit-test target. The desktop owns
// its BoxHandles, so this reads its own inert numbers — nothing crosses a realm.
function iconTargets(): MarqueeTarget[] {
  const result: MarqueeTarget[] = [];
  for (const [iconId, ctrl] of iconControllers) {
    const r = ctrl.getBoundingClientRect();
    result.push({ id: iconId, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom } });
  }
  return result;
}

// Toggle every icon's selection to match the band's current hit-set.
function applyMarqueeHits(rect: MarqueeRect): void {
  const hitSet = new Set(marqueeHits(rect, iconTargets()));
  for (const [iconId] of iconControllers) setSelected(iconId, hitSet.has(iconId));
}

// Rubber-band select on the bare desktop. Composes the host pointer drag source
// (pc-os/pointer beginDrag — projects frozen numbers) with the inert Marquee
// widget: each move recomputes the band rect, drives the <Marquee> band signal,
// and re-selects intersecting icons; the band clears on pointerup/cancel.
function wireMarqueeFromLayer(pointerId: number, startX: number, startY: number): void {
  beginDrag({
    pointerId,
    startX,
    startY,
    thresholdPx: 3,
    onMove(p) {
      const rect = marqueeRect(startX, startY, p.x, p.y, MARQUEE_SNAP);
      setBandRect(rect);
      applyMarqueeHits(rect);
    },
    onEnd(p) {
      const rect = marqueeRect(startX, startY, p.x, p.y, MARQUEE_SNAP);
      applyMarqueeHits(rect);
      setBandRect(null);
    },
    onCancel() {
      setBandRect(null);
    },
  });
}

// ── Keyboard navigation ───────────────────────────────────────────────────────

const ARROW_DIRS: Record<string, "left" | "right" | "up" | "down"> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "up",
  ArrowDown: "down",
};

function nearestInDirection(
  currentId: string,
  dir: string,
): string | null {
  const cur = iconControllers.get(currentId)?.getBoundingClientRect();
  if (!cur) return null;
  const cx = cur.left + cur.width / 2;
  const cy = cur.top + cur.height / 2;

  let best: string | null = null;
  let bestScore = Infinity;

  for (const [id, ctrl] of iconControllers) {
    if (id === currentId) continue;
    const r = ctrl.getBoundingClientRect();
    const ox = r.left + r.width / 2;
    const oy = r.top + r.height / 2;
    const dx = ox - cx;
    const dy = oy - cy;
    let score: number;
    if (dir === "right" && dx > 0) score = dx + 3 * Math.abs(dy);
    else if (dir === "left" && dx < 0) score = -dx + 3 * Math.abs(dy);
    else if (dir === "down" && dy > 0) score = dy + 3 * Math.abs(dx);
    else if (dir === "up" && dy < 0) score = -dy + 3 * Math.abs(dx);
    else continue;
    if (score < bestScore) { bestScore = score; best = id; }
  }
  return best;
}

function moveSelection(dir: string): boolean {
  const sel = selectedIds();
  if (!iconControllers.size) return false;

  const currentId = sel[0] ?? null;
  if (!currentId) {
    // No selection — pick the first icon.
    const nextEntry = iconControllers.keys().next();
    const firstId: string | undefined = nextEntry.done ? undefined : nextEntry.value;
    if (firstId) selectOnly(firstId);
    return true;
  }
  const nextId = nearestInDirection(currentId, dir);
  if (!nextId) return true;
  selectOnly(nextId);
  return true;
}

// ── Rerender ─────────────────────────────────────────────────────────────────

let renderGen = 0;
let setIcons: ((specs: IconSpec[]) => void) | null = null;

async function rerenderIcons(): Promise<void> {
  if (!setIcons) return;
  const myGen = ++renderGen;

  const prevSelected = new Set(selectedIds());

  const entries: VfsEntry[] = await list("/Home/Desktop").catch((err: unknown) => {
    console.error("[desktop] vfs.list failed for /Home/Desktop:", err);
    return [];
  });
  if (myGen !== renderGen) return;

  entries.sort((a, b) => {
    const ao = a.ordinal ?? Infinity;
    const bo = b.ordinal ?? Infinity;
    if (ao !== bo) return ao - bo;
    return nameOf(a).localeCompare(nameOf(b));
  });

  const trash = await trashSpec();
  if (myGen !== renderGen) return;

  const mainSpecs: IconSpec[] = [pcSpec(), networkSpec()];
  for (const entry of entries) {
    mainSpecs.push(await vfsEntrySpec(entry));
    if (myGen !== renderGen) return;
  }

  const area = workingArea();
  trash.pos = trashPosition(area);
  const positions = resolvePositions(mainSpecs, area);
  mainSpecs.forEach((s, i) => (s.pos = positions[i]));

  const allSpecs = [...mainSpecs, trash];

  // Rebuild controller + spec maps; carry positions forward.
  const newPositions = new Map<string, Pos>();
  const newSpecsById = new Map<string, IconSpec>();
  for (const s of allSpecs) {
    newPositions.set(s.id, s.pos);
    newSpecsById.set(s.id, s);
  }
  iconPositions = newPositions;
  iconSpecsById = newSpecsById;

  // Reset selection signals — keep ids that still exist.
  const newSelectionMap: SelectionMap = new Map();
  for (const s of allSpecs) {
    const [, setSel] = getOrCreateSelectedSignal(s.id);
    newSelectionMap.set(s.id, [selectionMap.get(s.id)?.[0] ?? (() => false), setSel]);
    // Restore selection for surviving ids.
    setSel(prevSelected.has(s.id));
  }
  selectionMap = newSelectionMap;

  // Remove controllers for icons that no longer exist.
  for (const id of iconControllers.keys()) {
    if (!newSpecsById.has(id)) iconControllers.delete(id);
  }

  if (myGen !== renderGen) return;
  setIcons(allSpecs);
}

// ── Desktop layer spec ────────────────────────────────────────────────────────

const DESKTOP_Z = "10"; // Z.desktop band — below windows, above grid

/**
 * Chrome factory — called once by loadChrome.
 * Returns an inert reactive spec for the full-viewport desktop layer.
 */
export function Chrome() {
  const [icons, setIconsSignal] = createSignal<IconSpec[]>([]);
  setIcons = setIconsSignal;

  // Seed + initial render (async, fires after Chrome() returns).
  void seedDesktop()
    .then(() => reconcileDesktop())
    .then(() => rerenderIcons())
    .catch((err: unknown) => {
      console.error("[desktop] init failed:", err);
    });

  // Debounced rerender for viewport resize. The grid fires onResize whenever the
  // viewport changes; we piggyback to re-layout icons at the new working area.
  // Uses pc-os/time.timeout (not raw setTimeout — that's absent in the compartment).
  let cancelResizeTimer: (() => void) | null = null;
  const scheduleRerender = (): void => {
    cancelResizeTimer?.();
    cancelResizeTimer = timeout(100, () => {
      cancelResizeTimer = null;
      void rerenderIcons();
    });
  };

  // Blueprint-grid wallpaper via pc-os/visual (no raw canvas in the compartment).
  // Pass scheduleRerender so icon positions reflow after viewport changes.
  mountGrid(scheduleRerender);

  // Also register directly via pc-os/viewport so icon positions reflow on resize
  // even when a wallpaper displaces the grid (grid's onResize doesn't fire then).
  viewportOnResize(() => scheduleRerender());

  // VFS subscriptions for reactive updates.
  subscribe("/Home/Desktop", () => void rerenderIcons());
  subscribe("/Home/Trash", () => void rerenderIcons());

  // Keyboard nav: arrow keys + Enter.
  // Guarded: skip when a window is active (v1: no cb-window.active) or when the
  // focused element is a text input (v1: isTextInput guard).
  pushHandler("desktop-icons", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
    if (hasActiveWindow()) return false;
    if (isTextInput()) return false;
    if (e.key === "Enter") {
      const sel = selectedIds();
      if (sel.length === 0) return false;
      const spec = iconSpecsById.get(sel[0]);
      if (spec) { spec.open(); return true; }
      return false;
    }
    const dir = ARROW_DIRS[e.key];
    if (!dir) return false;
    return moveSelection(dir);
  });

  const handleLayerPointerDown = (e: {
    button: number;
    target: unknown;
    clientX: number;
    clientY: number;
    pointerId: number;
  }) => {
    if (e.button !== 0) return;
    // If the pointer is NOT on an icon (caught by icon's own stopPropagation),
    // clear selection, defocus any active window (v1 desktop-click
    // deactivation), and start marquee.
    clearAllSelection();
    deactivateWindows();
    wireMarqueeFromLayer(e.pointerId, e.clientX, e.clientY);
  };

  const handleLayerContextMenu = (e: {
    preventDefault(): void;
    clientX: number;
    clientY: number;
  }) => {
    e.preventDefault();
    openDesktopContextMenu(e.clientX, e.clientY);
  };

  return (
    <Box
      style={{
        position: "fixed",
        inset: "0",
        zIndex: DESKTOP_Z,
        pointerEvents: "auto",
      }}
      data-desktop=""
      onPointerDown={handleLayerPointerDown}
      onContextMenu={handleLayerContextMenu}
      onDragOver={(payload: DragPayload) => {
        if (iconDragState) payload.dropEffect = "move"; // internal icon reposition
        else if (payload.files.length) payload.dropEffect = "copy"; // OS files drop-in
      }}
      onDrop={(payload: DragPayload, point: { x: number; y: number }) => {
        // OS files dropped from outside the browser → import into the desktop
        // folder (host-side; File objects never enter this compartment), then
        // place them near the drop point.
        if (payload.files.length && payload.importFilesTo) {
          void payload.importFilesTo("/Home/Desktop")
            .then((paths) => placeImported(paths, point))
            .catch((err: unknown) => console.error("[desktop] import dropped files failed", err));
          return;
        }
        // Otherwise an icon was dragged onto the empty desktop → reposition. A
        // Trash/folder drop runs first and nulls iconDragState, so this no-ops.
        repositionIconsTo(point);
        endIconDrag();
      }}
    >
      {() =>
        icons().map((spec) => {
          // Ensure a position signal exists for this icon.
          let posSig = iconPosSignals.get(spec.id);
          if (!posSig) {
            posSig = createSignal(spec.pos);
            iconPosSignals.set(spec.id, posSig);
          } else {
            // Sync the signal to the latest position from the rerender.
            posSig[1](spec.pos);
          }
          const [getPos] = posSig;
          // Ensure a selection signal exists for this icon.
          const [getSelected] = getOrCreateSelectedSignal(spec.id);
          return (
            <DesktopIcon
              spec={spec}
              getPos={getPos}
              getSelected={getSelected}
            />
          );
        })
      }
      <Marquee rect={bandRect} />
    </Box>
  );
}
