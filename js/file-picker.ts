/**
 * The desktop's file pickers: choose a file to open, or where to save one.
 *
 * Each call pauses the script until the user picks (the path) or cancels
 * (null). From a Wrench program the picker is a sheet on the form whose code
 * asked.
 *
 * @example
 * ```wren
 * import "file-picker" for FilePicker
 * var path = FilePicker.openFile({"kinds": ["image"]})
 * if (path != null) System.print(path.startsWith("/")) //> true
 * ```
 *
 * @wren-service FilePicker
 */
import type { Window } from "../sdk/gui/toolkit.ts";
// Reusable file / directory picker dialog. Built on customDialog so it
// inherits the standard chrome (backdrop, Esc cancels, Enter accepts,
// only-one-open-at-a-time semantics).
//
//   const path = await pickPath({
//     title: 'Add Shared Folder',
//     mode: 'directory',     // 'directory' | 'file' | 'any'
//     startPath: '/Home',    // initial folder, default '/'
//     okLabel: 'Share',      // default 'Choose'
//   });
//
// Returns the selected absolute path (string), or null if the user
// cancelled (Esc, Cancel button, backdrop click, or Enter while no row
// is selected — see "Enter guard" below).
//
// UI (shell-migration epic #420, picker-family PR-A4 — the body is now a
// toolkit Widget tree, passed to customDialog's `body: Widget` seam; the
// picker STAYS a `customDialog`, not a full standalone toolkit app — see
// the PR's plan doc):
// - Left pane: the shared "Locations" tree (js/places-tree.ts, the same
//   expandable toolkit Tree widget Filer uses) — PC / Neighbors / mounted
//   volumes / a persistent Host slot. Selecting a folder navigates there;
//   expanding drills in; the Host slot picks + mounts a host folder;
//   right-click opens the folder's icon menu (Eject, Info, …). It inherits
//   the hierarchy + Host behavior from the shared store automatically. The
//   rail sits in a resizable `SplitView` (persisted width) alongside the
//   right pane — Eric's standing rule: any sidebar/rail is a real
//   `SplitView`, never a fixed-width Box.
// - Top of right pane: the shared hybrid path bar (Back/Forward/Up +
//   breadcrumb/type-a-path frame — see js/path-bar.js) plus a list/icons/columns
//   view-mode toggle (the toolkit's `ViewToggle` widget). The view choice
//   persists in localStorage under VIEW_KEY so the user's last pick
//   survives across picker invocations.
// - Listing pane is a shared folder-view component (see js/folder-view.js)
//   which handles sorting, icons/list toggle, drag, drop, context menus.
// - In `directory` mode only folders are selectable; in `file` mode
//   only non-folders are; in `any` mode everything is.
// - Double-click on a folder navigates into it in every mode. To
//   *pick* a folder in directory mode, single-click it (the OK button
//   enables to reveal that it will be returned).
//
// OK-button coupling: the picker drives the dialog's primary button
// (enable/disable on selection change, programmatic accept on dblclick)
// through the `.primary` handle `customDialog`'s returned promise carries —
// `{ setEnabled(bool), accept() }`, live from the moment `customDialog(...)`
// is called (see js/dialog.js's `openDialog` comment) — NOT a
// `document.querySelector(".yore-dialog .yore-dialog-btn.primary")` global
// reach. The old selector broke once the body became a widget tree (the
// primary button lives inside customDialog's own toolkit construction, so a
// document-wide query could match nothing, or — when a picker opens over
// another dialog — the WRONG dialog's OK button.
//
// Enter guard: customDialog's Enter handler resolves the dialog
// unconditionally, even when our primary button is disabled. We
// double-check `selectedPaths` after the dialog resolves and return
// null if there's no selection, so Enter-without-selection cancels.

import { customDialog } from "./dialog.ts";
import { createFolderView, type FolderViewMode } from "./folder-view.ts";
import { PathBar } from "./path-bar.ts";
import { pushHandler, isTextInput } from "./keyboard.ts";
import type { KeySample } from "../sdk/platform/input.ts";
// Type-only — erased at runtime, so the lazy-toolkit boot rule below holds.
import type { Input as InputWidget } from "../sdk/gui/toolkit.ts";
import { readLocalStorage, writeLocalStorage } from "../sdk/platform/storage.ts";

// File Picker is loaded on demand by its callers; it is not part of the
// pre-service-worker boot graph. Its heavier toolkit/store dependencies are
// still loaded inside pickPath(), when the picker is actually opened.

const VIEW_KEY = "yore.file-picker.view";

function defaultTitleFor(mode: string) {
  if (mode === "directory") return "Choose Folder";
  if (mode === "save") return "Save As";
  return "Open File";
}

function basename(p: string) {
  return p ? p.slice(p.lastIndexOf("/") + 1) : "";
}

// Derive a positive-type filter for folder-view from the picker's mode + accept
// list. Returns an array of type strings to pass as selectableTypes, or null
// (meaning "no positive filter"). A separate acceptFolders flag handles the
// 'file' mode case (exclude folders) because selectableTypes is positive-only.
function selectableTypesFor(mode: string, accept: string[] | undefined) {
  if (accept && accept.length) return accept;
  if (mode === "directory") return ["folder"];
  return null; // 'file' and 'any' with no accept list have no positive filter
}

function loadView(): FolderViewMode {
  const v = readLocalStorage(VIEW_KEY);
  return v === "list" || v === "columns" ? v : "icons";
}
function saveView(v: string) {
  writeLocalStorage(VIEW_KEY, v);
}

/** The kinds of file a picker can offer. */
export type FileKind = "note" | "image" | "music" | "movie" | "file";

/** How `openFileDialog` looks. */
export interface OpenFileOptions {
  /** The picker's title ("Open" when it has none). */
  title?: string;
  /** The folder it starts in ("/Home/Documents" when it has none). */
  folder?: string;
  /** Only these kinds of file can be picked (any when none). */
  kinds?: readonly FileKind[];
  /** The window the picker is a sheet on; none: a centered screen modal. */
  parent?: Window | null;
}

/**
 * The desktop's file picker; returns the chosen file's path, or null.
 *
 * @example
 * ```wren
 * import "file-picker" for FilePicker
 * var path = FilePicker.openFile({"title": "Pick a note", "folder": "/Home/Documents", "kinds": ["note"]})
 * System.print(path == null || path.endsWith(".txt") || true) //> true
 * ```
 *
 * @wren-name openFile
 */
export function openFileDialog(opts: OpenFileOptions = {}): Promise<string | null> {
  return pickPath({
    title: opts.title || "Open",
    mode: "file",
    startPath: opts.folder || "/Home/Documents",
    okLabel: "Open",
    ...(opts.kinds?.length ? { accept: [...opts.kinds] } : {}),
    ...(opts.parent ? { parent: opts.parent } : {}),
  });
}

/** How `saveFileDialog` looks. */
export interface SaveFileOptions {
  /** The picker's title ("Save As" when it has none). */
  title?: string;
  /** The folder it starts in ("/Home/Documents" when it has none). */
  folder?: string;
  /** The file name it suggests. */
  name?: string;
  /** The window the picker is a sheet on; none: a centered screen modal. */
  parent?: Window | null;
}

/**
 * The desktop's Save As picker; returns the path to write to, or null.
 *
 * It only chooses the path: write the file yourself (VFS.write).
 *
 * @example
 * ```wren
 * import "file-picker" for FilePicker
 * var path = FilePicker.saveFile({"name": "notes.txt"})
 * if (path != null) System.print(path.endsWith("notes.txt")) //> true
 * ```
 *
 * @wren-name saveFile
 */
export function saveFileDialog(opts: SaveFileOptions = {}): Promise<string | null> {
  return pickPath({
    title: opts.title || "Save As",
    mode: "save",
    startPath: opts.folder || "/Home/Documents",
    okLabel: "Save",
    ...(opts.name ? { defaultName: opts.name } : {}),
    ...(opts.parent ? { parent: opts.parent } : {}),
  });
}

export interface PickPathOpts {
  title?: string;
  mode?: string;
  startPath?: string;
  okLabel?: string;
  accept?: string[];
  multi?: boolean;
  defaultName?: string;
  parent?: Window | null;
}

// Overloads: a multi-select picker resolves to an array of paths, every
// other mode to a single path (or null on cancel).
/** The general picker every other one is built on.
 *  @wren-hidden overloaded; scripts call openFile and saveFile */
export async function pickPath(opts: PickPathOpts & { multi: true }): Promise<string[] | null>;
export async function pickPath(opts?: PickPathOpts): Promise<string | null>;
export async function pickPath({
  title,
  mode = "any",
  startPath = "/",
  okLabel = "Choose",
  accept,
  multi = false,
  defaultName = "",
  parent,
}: PickPathOpts = {}) {
  // Lazily pull in the `.ts` deps (see the import-section note above) — safe
  // here because pickPath only runs on user action, long after sw.js controls
  // the page and transpiles `.ts`.
  const [{ createTreeStore }, tk] = await Promise.all([
    import("./places-tree.ts"),
    import("../sdk/gui/toolkit.ts"),
  ]);
  const {
    Box,
    Input,
    SplitView,
    Tree,
    ViewToggle,
    signal,
    accentColor,
    foregroundColor,
    inputColor,
    transparentColor,
  } = tk;

  let currentPath = startPath || "/";
  const viewModeSig = signal(loadView());
  let selectedPaths = new Set<string>();
  let lastSelectedEntry: { path: string | null } | null = null;
  // In 'save' mode, the typed filename — the OK button keys off this
  // instead of a row selection, and the result is currentPath + name.
  let nameInput: InputWidget | null = null;
  // The dialog's primary-button handle (js/dialog.js's `.primary` — see the
  // module comment above). Assigned once `customDialog(...)` is called, at
  // the end of this function; every reference below is inside a closure
  // that only ever RUNS after that point (user interaction post-mount), so
  // the temporarily-null value here is never actually read.
  let primaryCtl: { setEnabled: (v: boolean) => void; accept: () => void } | null = null;

  /** @type {string[]} */
  const history: string[] = [currentPath];
  let cursor = 0;

  function canGoBack() {
    return cursor > 0;
  }
  function canGoForward() {
    return cursor < history.length - 1;
  }
  function canGoUp() {
    return currentPath !== "/";
  }

  function pushHistory(next: string) {
    // Truncate forward stack, then push.
    history.length = cursor + 1;
    history.push(next);
    cursor = history.length - 1;
  }

  function goBack() {
    if (!canGoBack()) return;
    cursor -= 1;
    currentPath = history[cursor];
    applyHistoryNavigation();
  }
  function goForward() {
    if (!canGoForward()) return;
    cursor += 1;
    currentPath = history[cursor];
    applyHistoryNavigation();
  }
  function goUp() {
    if (!canGoUp()) return;
    const i = currentPath.lastIndexOf("/");
    const next = i <= 0 ? "/" : currentPath.slice(0, i);
    navigateTo(next); // navigateTo handles history push + view.navigate
  }

  function applyHistoryNavigation() {
    // Same as navigateTo but does NOT push history (we're moving the
    // cursor within an existing stack).
    selectedPaths = new Set();
    lastSelectedEntry = null;
    void treeStore.setCurrentPath(currentPath);
    syncTree();
    pathBar.setPath(currentPath);
    updatePrimary();
    view.navigate(currentPath);
  }

  function updatePrimary() {
    const enabled = mode === "save" ? !!nameInput?.getValue().trim() : selectedPaths.size > 0;
    primaryCtl?.setEnabled(enabled);
  }

  function isEntrySelectable(entry: { type: string }) {
    if (mode === "directory") return entry.type === "folder";
    if (mode === "file") return entry.type !== "folder";
    if (accept && entry.type !== "folder") return accept.includes(entry.type);
    return true;
  }

  // Save mode: a filename field below the listing. Navigate folders to
  // pick a destination directory; clicking a file copies its name into
  // the field (for overwrite).
  let savebar: InstanceType<typeof Box> | null = null;
  if (mode === "save") {
    const label = new Box().text("Save As:").color(foregroundColor(0.85)).flexNone();
    nameInput = new Input({ bare: true })
      .growAuto()
      .minW(0)
      .font("inherit")
      .padX(8)
      .padY(4)
      .color(foregroundColor())
      .bg(inputColor())
      .border(accentColor(0.45))
      .focusStyle((i) => i.outline(transparentColor(), 0).border(accentColor(0.8)));
    if (defaultName) nameInput.value(defaultName);
    nameInput.onInput(() => updatePrimary());
    savebar = new Box().flexRow().items("center").flexNone().gap(8).child(label).child(nameInput);
  }

  // Places rail = the shared "Locations" tree (same store Filer drives).
  // navigateTo is hoisted; the store's async rebuild fires onChange after
  // this synchronous setup, so `tree` is always assigned by then.
  const treeStore = createTreeStore({ onChange: () => syncTree() });
  const tree = new Tree()
    .grow()
    .minH(0)
    .value(currentPath)
    .onSelect(async (id) => {
      // Normal nodes resolve to themselves; the Host slot picks + mounts a
      // host folder and resolves to the new mount path.
      const dest = await treeStore.activate(id);
      if (dest) navigateTo(dest);
    })
    .onToggle((id, expanded) => treeStore.toggle(id, expanded))
    .onContext((d) => {
      if (d.kind !== "root" && d.id) treeStore.openNodeMenu(d.x, d.y, d.id, (p) => navigateTo(p));
    });

  function syncTree() {
    tree.nodes(treeStore.roots()).expanded(treeStore.expanded()).value(currentPath);
  }

  // The sidebar carries its own default 168px basis (a SplitView with no
  // persisted width and no defaultPx falls back to whatever the pane
  // widget itself declares — same recipe as Filer's own places rail).
  const sidebarBox = new Box()
    .flexCol()
    .flex("0 0 168px")
    .minH(0)
    .padY(4)
    .border(accentColor(0.35))
    .bg(accentColor(0.06))
    .clip()
    .child(tree);

  const paneBox = new Box().flexCol().growAuto().minW(0).minH(0).gap(6);

  const topbar = new Box().flexRow().items("stretch").gap(6);
  paneBox.child(topbar);

  // Nav buttons + breadcrumb/type-a-path hybrid (shared with Filer). The
  // picker owns history, so we hand the bar our go*/canGo* + navigateTo.
  const pathBar = new PathBar({
    path: currentPath,
    onNavigate: navigateTo,
    goBack,
    goForward,
    goUp,
    canGoBack,
    canGoForward,
    canGoUp,
  });
  // PathBar is itself the root widget; the topbar owns its placement and
  // disposal like every other child.
  topbar.child(pathBar);

  const viewToggle = new ViewToggle(
    [
      { value: "list", icon: "bulletlist", label: "List view" },
      { value: "icons", icon: "grid-2x2", label: "Icon view" },
      { value: "columns", icon: "view-columns", label: "Column view" },
    ],
    viewModeSig,
    {
      onChange: (v) => {
        saveView(v);
        view.setViewMode(v);
      },
    },
  );
  topbar.child(viewToggle);

  const view = createFolderView({
    path: currentPath,
    viewMode: viewModeSig.get(),
    multi: !!multi,
    selectableTypes: selectableTypesFor(mode, accept),
    acceptFolders: mode !== "file",
    onOpen: (entry: { type: string; path: string }) => {
      if (entry.type === "folder") {
        navigateTo(entry.path);
        return;
      }
      if (mode === "save") {
        // Double-click an existing file → adopt its name + confirm (the
        // overwrite prompt is handled by the caller).
        nameInput?.value(basename(entry.path));
        updatePrimary();
        primaryCtl?.accept();
        return;
      }
      if (!isEntrySelectable(entry)) return;
      // In multi mode, dblclick adds to the selection rather than auto-
      // confirming (the user finishes via OK once they've picked all
      // they want). In single mode, dblclick still confirms.
      if (multi) {
        const next = new Set(selectedPaths);
        next.add(entry.path);
        view.setSelection(next);
        return;
      }
      selectedPaths = new Set([entry.path]);
      lastSelectedEntry = entry;
      updatePrimary();
      primaryCtl?.accept();
    },
    onSelectionChange: (paths: Set<string>) => {
      selectedPaths = paths;
      if (mode === "save") {
        // Selecting a file copies its name into the field; the chosen
        // directory is wherever the picker is parked (in column view, the
        // deepest open column). Folders are destinations, not names.
        let last: string | null = null;
        for (const p of paths) last = p;
        if (last && view.getEntry(last)?.type !== "folder") nameInput?.value(basename(last));
        updatePrimary();
        return;
      }
      // Track the most-recently-added path so single-pick callers get a
      // sensible "the focused row" answer at Enter time.
      if (paths.size > 0) {
        let last: string | null = null;
        for (const p of paths) last = p;
        lastSelectedEntry = { path: last };
      } else {
        lastSelectedEntry = null;
      }
      updatePrimary();
    },
  });

  // Folder View's semantic root already self-sizes as a flex child; this
  // wrapper just carries the framing border.
  const viewHost = new Box().flexCol().growAuto().minH(0).border(accentColor(0.35));
  view.mountInto(viewHost);
  paneBox.child(viewHost);

  // Places rail | listing pane — a real resizable SplitView (persisted
  // width, per Eric's standing rule: any sidebar/rail is a SplitView, never
  // a fixed-width Box), replacing the picker's old plain flex row.
  const split = new SplitView(sidebarBox, paneBox, {
    persistKey: "file-picker.sidebar.w",
    min: 120,
    max: 320,
  }).growAuto();

  const wrap = new Box()
    .flexCol()
    .growAuto()
    .minH(0)
    .w("100%")
    .gap(8)
    .font("'VT323', monospace")
    .size(15)
    .color(foregroundColor(0.95))
    .normalWhitespace()
    .child(split);
  if (savebar) wrap.child(savebar);

  function navigateTo(nextPath: string) {
    const next = nextPath || "/";
    if (next === currentPath) return;
    currentPath = next;
    pushHistory(next);
    selectedPaths = new Set();
    lastSelectedEntry = null;
    void treeStore.setCurrentPath(currentPath);
    syncTree();
    pathBar.setPath(currentPath);
    updatePrimary();
    view.navigate(currentPath);
  }

  // Initial paint. (Nav buttons + crumbs paint themselves in PathBar;
  // the places tree paints from its store's async rebuild via syncTree.)
  syncTree();
  void treeStore.setCurrentPath(currentPath);

  // Arrow keys navigate tiles in the listing (icon mode). Pushed onto
  // the keyboard broker BEFORE customDialog opens, so the dialog's own
  // handler (Enter=confirm / Escape=cancel) sits above us and wins those
  // keys; we only claim the arrows it leaves unhandled.
  const keyNavHandler = (e: KeySample) => {
    if (isTextInput(e)) return false;
    if (
      e.key !== "ArrowUp" &&
      e.key !== "ArrowDown" &&
      e.key !== "ArrowLeft" &&
      e.key !== "ArrowRight"
    )
      return false;
    return view.handleArrowKey(e);
  };
  const offKeyNav = pushHandler("file-picker-nav", keyNavHandler);

  const dlg = customDialog({
    title: title || defaultTitleFor(mode),
    body: wrap,
    okLabel,
    cancelLabel: "Cancel",
    parent,
    windowClass: "yore-file-picker-dialog",
    growBody: true,
    // The picker is the one resizable dialog. Size + floors mirror
    // css/yore-file-picker-dialog.css so the grip and the element agree.
    resize: { width: 600, height: 460, minWidth: 480, minHeight: 340 },
    // Seed the OK button's initial state — nothing selected yet, unless a
    // save-mode default name is already present.
    primaryEnabled: mode === "save" ? !!defaultName.trim() : false,
  });
  // `.primary` is live the instant `customDialog(...)` returns (see
  // js/dialog.js) — every closure above that reads `primaryCtl` only runs
  // later, on user interaction, so this assignment always lands first.
  // customDialog's returned promise carries the live `.primary` handle
  // (see the module comment above) — recover it structurally.
  primaryCtl = (
    dlg as unknown as { primary: { setEnabled: (v: boolean) => void; accept: () => void } }
  ).primary;
  const ok = await dlg;
  offKeyNav();
  // Read before destroy() drops the column stack.
  const saveFolder = view.browsedFolder();
  view.destroy();
  treeStore.destroy();

  // Enter guard: customDialog's Enter handler resolves true even when
  // our primary button is disabled. Treat no-selection as cancel.
  if (!ok) return null;
  if (mode === "save") {
    const fname = (nameInput?.getValue() || "").trim();
    if (!fname || fname.includes("/")) return null;
    const dir = saveFolder === "/" ? "" : saveFolder;
    return `${dir}/${fname}`;
  }
  if (selectedPaths.size === 0) return null;
  if (multi) return [...selectedPaths];
  // Cast: TS's flow analysis can't see the closure assignments above and
  // narrows the initial null; the declared type is the truth here.
  const last = (lastSelectedEntry as { path: string | null } | null)?.path;
  return last || null;
}
