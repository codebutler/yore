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
//   breadcrumb/type-a-path frame — see js/path-bar.js) plus a list/icons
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
import { createFolderView, folderViewSheet } from "./folder-view.ts";
import { createPathBar } from "./path-bar.ts";
import { pushHandler, isTextInput } from "./keyboard.ts";
import { iconTileSheet } from "./icon-tile.ts";
// Type-only — erased at runtime, so the lazy-toolkit boot rule below holds.
import type { Input as InputWidget } from "../sdk/gui/toolkit.ts";

// NOTE: the toolkit Tree/SplitView/ViewToggle + shared places store (both
// `.ts`) are imported LAZILY inside pickPath(), not statically here.
// file-picker.js sits in the static boot graph (main.js → run-dialog.js →
// file-picker.js), and a static `.ts` import is fetched during the first
// *uncontrolled* page load — before sw.js is claiming the page and
// transpiling `.ts` — so the raw `.ts` comes back as
// application/octet-stream and the whole boot chain fails to load
// ("Expected a JavaScript-or-Wasm module script"). A dynamic import() runs
// only when the user opens a picker, which is always post-boot with sw.js in
// control. See CLAUDE.md "A page must be SW-controlled before it imports .ts".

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

function loadView(): "list" | "icons" {
  const v = localStorage.getItem(VIEW_KEY);
  return v === "list" ? "list" : "icons";
}
function saveView(v: string) {
  try {
    localStorage.setItem(VIEW_KEY, v);
  } catch {}
}

export interface PickPathOpts {
  title?: string;
  mode?: string;
  startPath?: string;
  okLabel?: string;
  accept?: string[];
  multi?: boolean;
  defaultName?: string;
  parent?: unknown;
}

// Overloads: a multi-select picker resolves to an array of paths, every
// other mode to a single path (or null on cancel).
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
  const { Box, FieldLabel, Input, SplitView, Tree, ViewToggle, signal, accent, fg } = tk;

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
    const label = new FieldLabel("Save As:").color(fg(0.85)).flexNone();
    nameInput = new Input({ bare: true })
      .growAuto()
      .minW(0)
      .font("inherit")
      .padX(8)
      .padY(4)
      .color(fg())
      .bg("var(--bg-input)")
      .border(accent(0.45))
      .focusStyle((i) => i.outline("none").border(accent(0.8)));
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
      if (d.kind !== "empty" && d.id) treeStore.openNodeMenu(d.x, d.y, d.id, (p) => navigateTo(p));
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
    .border(accent(0.35))
    .bg(accent(0.06))
    .clip()
    .child(tree);

  const paneBox = new Box().flexCol().growAuto().minW(0).minH(0).gap(6);

  const topbar = new Box().flexRow().items("stretch").gap(6);
  paneBox.child(topbar);

  // Nav buttons + breadcrumb/type-a-path hybrid (shared with Filer). The
  // picker owns history, so we hand the bar our go*/canGo* + navigateTo.
  // createPathBar is async (it lazy-loads sdk/gui toolkit widgets) — see
  // js/path-bar.js's header comment; pickPath is already an async function.
  const pathBar = await createPathBar({
    path: currentPath,
    onNavigate: navigateTo,
    goBack,
    goForward,
    goUp,
    canGoBack,
    canGoForward,
    canGoUp,
  });
  // path-bar.js's own root widget is already self-sizing (`.growAuto()`),
  // so adopting its element straight into the flex-row topbar (an ESCAPE
  // HATCH for a caller-created element — same posture as Filer's
  // `.hostEl()` use of the identical module) needs no extra wrapper.
  topbar.adoptEl(pathBar.el);

  const viewToggle = new ViewToggle(
    [
      { value: "list", icon: "bulletlist", label: "List view" },
      { value: "icons", icon: "grid-2x2", label: "Icon view" },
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
        // directory is just wherever the picker is currently parked.
        let last: string | null = null;
        for (const p of paths) last = p;
        if (last) nameInput?.value(basename(last));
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

  // The folder-view's own root already self-sizes as a flex child
  // (js/folder-view.js's folderViewSheet() sets flex/min-height/display on
  // `.yore-folder-view`); this wrapper just carries the framing border.
  const viewHost = new Box().flexCol().growAuto().minH(0).border(accent(0.35));
  viewHost.adoptEl(view.el);
  paneBox.child(viewHost);

  // Places rail | listing pane — a real resizable SplitView (persisted
  // width, per Eric's standing rule: any sidebar/rail is a SplitView, never
  // a fixed-width Box), replacing the picker's old plain flex row.
  const split = new SplitView(sidebarBox, paneBox, {
    persistKey: "file-picker.sidebar.w",
    min: 120,
    max: 320,
  })
    .growAuto()
    .minH(0);

  const wrap = new Box()
    .flexCol()
    .growAuto()
    .minH(0)
    .w("100%")
    .gap(8)
    .font("'VT323', monospace")
    .size(15)
    .color(fg(0.95))
    .whiteSpace("normal")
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

  // Initial paint. (Nav buttons + crumbs paint themselves in createPathBar;
  // the places tree paints from its store's async rebuild via syncTree.)
  syncTree();
  void treeStore.setCurrentPath(currentPath);

  // Arrow keys navigate tiles in the listing (icon mode). Pushed onto
  // the keyboard broker BEFORE customDialog opens, so the dialog's own
  // handler (Enter=confirm / Escape=cancel) sits above us and wins those
  // keys; we only claim the arrows it leaves unhandled.
  // Cast: js/keyboard.ts's pushHandler still carries a call-site-union
  // handler type mid-conversion; the real contract is (e: KeyboardEvent) =>
  // boolean | void, which this handler satisfies.
  const keyNavHandler = (e: KeyboardEvent) => {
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
  const offKeyNav = pushHandler(
    "file-picker-nav",
    keyNavHandler as Parameters<typeof pushHandler>[1],
  );

  const dlg = customDialog({
    title: title || defaultTitleFor(mode),
    body: wrap,
    okLabel,
    cancelLabel: "Cancel",
    parent,
    styles: [iconTileSheet(), folderViewSheet()],
    windowClass: "yore-file-picker-dialog",
    growBody: true,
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
  pathBar.destroy(); // pop the path-edit handler if the dialog closed mid-edit
  view.destroy();
  treeStore.destroy();

  // Enter guard: customDialog's Enter handler resolves true even when
  // our primary button is disabled. Treat no-selection as cancel.
  if (!ok) return null;
  if (mode === "save") {
    const fname = (nameInput?.getValue() || "").trim();
    if (!fname || fname.includes("/")) return null;
    const dir = currentPath === "/" ? "" : currentPath;
    return `${dir}/${fname}`;
  }
  if (selectedPaths.size === 0) return null;
  if (multi) return [...selectedPaths];
  // Cast: TS's flow analysis can't see the closure assignments above and
  // narrows the initial null; the declared type is the truth here.
  const last = (lastSelectedEntry as { path: string | null } | null)?.path;
  return last || null;
}
