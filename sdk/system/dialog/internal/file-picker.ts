/**
 * The desktop's file pickers: choose a file to open, or where to save one.
 *
 * Each call pauses the script until the user picks (the path) or cancels
 * (null). From a Wrench program the picker is a sheet on the form whose code
 * asked.
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * var path = Dialog.openFile({"kinds": ["image"]})
 * if (path != null) System.print(path.startsWith("/")) //> true
 * ```
 *
 * @wren-service
 */
import { noteQuestion } from "../../../gui/internal/open-questions.ts";
import { Style } from "../../../gui/internal/style.ts";
import type { Window } from "../../../gui/toolkit.ts";
// Reusable file / directory picker dialog. Built on customDialog so it
// inherits the standard chrome (backdrop, Esc cancels, Enter accepts,
// only-one-open-at-a-time semantics).
//
//   const path = await pickPath({
//     title: 'Add Shared Folder',
//     mode: 'directory',     // 'directory' | 'file' | 'any'
//     startPath: folder('home'), // initial folder, default '/'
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
// - The browse view — Locations rail, path field, view toggle and the shared
//   folder view — is the file manager's, which the shell installs through
//   sdk/system/dialog/internal/file-picker-browse.ts (the picker never imports the file manager; see
//   that file and shell/file-manager/file-browse-view.ts). Below it, in `save` mode, sits the
//   picker's own Save As field.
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
// is called (see sdk/system/dialog.js's `openDialog` comment) — NOT a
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

import { acceptsFile } from "./file-accept.ts";
import { dialogWorkerTransport } from "./transport.ts";
import { folder, moveToTrash } from "../../files.ts";
import { userPicked } from "../../files/internal/files-binding.ts";
import { nameFault } from "../../files/internal/name-fault.ts";
import {
  filePanelHost,
  type FilePanelHost,
  type FilePanelRequest,
} from "../../../platform/file-panels.ts";
import { customDialog, customDialogWindow, type CustomDialog } from "./open-dialog.ts";
import { isMobile } from "../../environment/internal/mobile.ts";
import { loadPickerBrowseView } from "./file-picker-browse.ts";
import { pushHandler, isTextInput } from "../../keyboard.ts";
import type { KeySample } from "../../../platform/input.ts";
// Type-only — erased at runtime, so the lazy-toolkit boot rule below holds.
import type { Input as InputWidget } from "../../../gui/toolkit.ts";

// File Picker is loaded on demand by its callers; it is not part of the
// pre-service-worker boot graph. Its heavier toolkit dependencies and the
// browse view are still loaded inside pickPath(), when the picker is opened.

function defaultTitleFor(mode: string) {
  if (mode === "directory") return "Choose Folder";
  if (mode === "save") return "Save As";
  return "Open File";
}

function basename(p: string) {
  return p ? p.slice(p.lastIndexOf("/") + 1) : "";
}

// Derive a positive-type filter for the browse view from the picker's mode + accept
// list. Returns an array of type strings to pass as selectableTypes, or null
// (meaning "no positive filter"). A separate acceptFolders flag handles the
// 'file' mode case (exclude folders) because selectableTypes is positive-only.
function selectableTypesFor(mode: string, accept: string[] | undefined) {
  if (accept && accept.length) return accept;
  if (mode === "directory") return ["folder"];
  return null; // 'file' and 'any' with no accept list have no positive filter
}

/** The kinds of file a picker can offer. */
export type FileKind = "note" | "image" | "music" | "movie" | "file";

/** One choice of the files a picker offers. */
export interface FileFilter {
  /** Its name in the picker's list ("Pictures"). */
  label: string;
  /** Comma-separated extensions or MIME types; "" for any file. */
  accept: string;
}

/** How `openFileDialog` looks. */
export interface OpenFileOptions {
  /** The picker's title ("Open" when it has none). */
  title?: string;
  /** The folder it starts in (the Documents folder when it has none). */
  folder?: string;
  /** Only these kinds of file can be picked (any when none). */
  kinds?: readonly FileKind[];
  /** Comma-separated extensions or MIME types, as in an HTML file input. */
  fileAccept?: string;
  /** Choices of files the user can switch between; it starts with the first. */
  filters?: readonly FileFilter[];
  /** The OK button's label ("Open" when it has none). */
  okLabel?: string;
  /** The window the picker is a sheet on; none: a centered screen modal. */
  parent?: Window | null;
  /** The owner's lifetime: when it aborts the picker closes unanswered. */
  signal?: AbortSignal;
}

/**
 * The desktop's file picker; returns the chosen file's path, or null.
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * import "system/files" for Files
 * var path = Dialog.openFile({"title": "Pick a note", "folder": Files.folder("documents"), "kinds": ["note"]})
 * System.print(path == null || path.endsWith(".txt") || true) //> true
 * ```
 *
 * @example
 * ```ts
 * import { openFileDialog } from "../../sdk/system/dialog.ts";
 * import { readText } from "../../sdk/system/files.ts";
 * const path = await openFileDialog({ kinds: ["note"], parent: window });
 * if (path !== null) console.log(await readText(path));
 * ```
 *
 * @wren-name openFile
 */
export async function openFileDialog(opts: OpenFileOptions = {}): Promise<string | null> {
  const remote = dialogWorkerTransport();
  if (remote) return remote.openFile(opts);
  boundFilePanels();
  return pickPath({
    title: opts.title || "Open",
    mode: "file",
    fileAccept: opts.fileAccept,
    ...(opts.filters?.length ? { filters: opts.filters } : {}),
    startPath: opts.folder || folder("documents"),
    okLabel: opts.okLabel || "Open",
    ...(opts.kinds?.length ? { accept: [...opts.kinds] } : {}),
    ...(opts.parent ? { parent: opts.parent } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
}

/**
 * Choose several files; returns only the paths explicitly selected.
 *
 * @wren-name openFiles
 */
export async function openFilesDialog(opts: OpenFileOptions = {}): Promise<string[] | null> {
  const remote = dialogWorkerTransport();
  if (remote) return remote.openFiles(opts);
  boundFilePanels();
  return pickPath({
    title: opts.title || "Open Files",
    mode: "file",
    fileAccept: opts.fileAccept,
    ...(opts.filters?.length ? { filters: opts.filters } : {}),
    multi: true,
    startPath: opts.folder || folder("documents"),
    okLabel: opts.okLabel || "Open",
    ...(opts.kinds?.length ? { accept: [...opts.kinds] } : {}),
    parent: opts.parent,
    signal: opts.signal,
  });
}

/** How `saveFileDialog` looks. */
export interface SaveFileOptions {
  /** Optional format or destination guidance shown inside the picker. */
  description?: string;
  /** The picker's title ("Save As" when it has none). */
  title?: string;
  /** The folder it starts in (the Documents folder when it has none). */
  folder?: string;
  /** The file name it suggests. */
  name?: string;
  /** The OK button's label ("Save" when it has none). */
  okLabel?: string;
  /** The window the picker is a sheet on; none: a centered screen modal. */
  parent?: Window | null;
  /** The owner's lifetime: when it aborts the picker closes unanswered. */
  signal?: AbortSignal;
}

/**
 * The desktop's Save As picker; returns the path to write to, or null.
 *
 * It only chooses the path: write the file yourself (Files.write).
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * var path = Dialog.saveFile({"name": "notes.txt"})
 * if (path != null) System.print(path.endsWith("notes.txt")) //> true
 * ```
 *
 * @example
 * ```ts
 * import { saveFileDialog } from "../../sdk/system/dialog.ts";
 * import { writeText } from "../../sdk/system/files.ts";
 * const path = await saveFileDialog({ name: "notes.txt", parent: window });
 * if (path !== null) await writeText(path, "Remember the milk.");
 * ```
 *
 * @wren-name saveFile
 */
export async function saveFileDialog(opts: SaveFileOptions = {}): Promise<string | null> {
  const remote = dialogWorkerTransport();
  if (remote) return remote.saveFile(opts);
  boundFilePanels();
  return pickPath({
    description: opts.description,
    title: opts.title || "Save As",
    mode: "save",
    startPath: opts.folder || folder("documents"),
    okLabel: opts.okLabel || "Save",
    ...(opts.name ? { defaultName: opts.name } : {}),
    ...(opts.parent ? { parent: opts.parent } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
}

/** How `openFolderDialog` looks. */
export interface OpenFolderOptions {
  /** The picker's title ("Choose Folder" when it has none). */
  title?: string;
  /** The folder it starts in (the home folder when it has none). */
  folder?: string;
  /** The OK button's label ("Choose" when it has none). */
  okLabel?: string;
  /** The window the picker is a sheet on; none: a centered screen modal. */
  parent?: Window | null;
  /** The owner's lifetime: when it aborts the picker closes unanswered. */
  signal?: AbortSignal;
}

/**
 * The desktop's folder picker; returns the chosen folder's path, or null.
 *
 * Only folders can be picked: a single click chooses one, a double click
 * goes into it. With none chosen, OK answers the folder being shown.
 *
 * @example
 * ```wren
 * import "system/dialog" for Dialog
 * var folder = Dialog.openFolder({"title": "Share a Folder", "okLabel": "Share"})
 * if (folder != null) System.print(folder.startsWith("/")) //> true
 * ```
 *
 * @wren-name openFolder
 */
export async function openFolderDialog(opts: OpenFolderOptions = {}): Promise<string | null> {
  const remote = dialogWorkerTransport();
  if (remote) return remote.openFolder(opts);
  boundFilePanels();
  return pickPath({
    title: opts.title || "Choose Folder",
    mode: "directory",
    startPath: opts.folder || folder("home"),
    okLabel: opts.okLabel || "Choose",
    ...(opts.parent ? { parent: opts.parent } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
  });
}

export interface PickPathOpts {
  description?: string;
  title?: string;
  mode?: string;
  startPath?: string;
  okLabel?: string;
  accept?: string[];
  fileAccept?: string;
  filters?: readonly FileFilter[];
  multi?: boolean;
  defaultName?: string;
  parent?: Window | null;
  /** The owner's lifetime: when it aborts the picker closes unanswered. */
  signal?: AbortSignal;
}

// Overloads: a multi-select picker resolves to an array of paths, every
// other mode to a single path (or null on cancel).
/** The general picker every other one is built on (system callers only:
 *  programs use openFileDialog / openFolderDialog / saveFileDialog). */
export async function pickPath(opts: PickPathOpts & { multi: true }): Promise<string[] | null>;
export async function pickPath(opts?: PickPathOpts): Promise<string | null>;
export async function pickPath(opts: PickPathOpts = {}): Promise<string | string[] | null> {
  const host = boundFilePanels();
  const answer = userPicked(() => host.pick(panelRequest(opts), opts.signal));
  // (A panel of the system's own is no window of Yore's.)
  noteQuestion(opts.parent, answer, { signal: opts.signal });
  const picked = await answer;
  if (!picked?.length) return null;
  return opts.multi ? picked : (picked[0] ?? null);
}

/** The bound file panels; throws when the platform bound none. */
function boundFilePanels(): FilePanelHost {
  const host = filePanelHost();
  if (!host) throw new Error("File panels are not bound");
  return host;
}

const FILE_KINDS: readonly string[] = ["note", "image", "music", "movie", "file"];

/** A picker's options as the request every host's panels answer. Nothing is
 *  lost: `yorePickerOptions` turns it back into the same options. */
export function panelRequest(opts: PickPathOpts): FilePanelRequest {
  const listed = (accept: string) =>
    accept
      .split(",")
      .map((type) => type.trim())
      .filter(Boolean);
  const types = [
    ...(opts.accept ?? []),
    ...listed(opts.filters?.[0]?.accept ?? opts.fileAccept ?? ""),
  ];
  const mode =
    opts.mode === "file" || opts.mode === "directory" || opts.mode === "save" ? opts.mode : "any";
  return {
    mode,
    ...(opts.multi ? { multiple: true } : {}),
    ...(opts.title ? { title: opts.title } : {}),
    ...(opts.description ? { message: opts.description } : {}),
    ...(opts.okLabel ? { okLabel: opts.okLabel } : {}),
    ...(opts.startPath ? { startPath: opts.startPath } : {}),
    ...(opts.defaultName ? { defaultName: opts.defaultName } : {}),
    ...(types.length ? { types } : {}),
    ...(opts.filters?.length
      ? { filters: opts.filters.map(({ label, accept }) => ({ label, types: listed(accept) })) }
      : {}),
    ...(opts.parent ? { parent: opts.parent } : {}),
  };
}

/** A request as the Yore picker's own options. */
export function yorePickerOptions(request: FilePanelRequest, signal?: AbortSignal): PickPathOpts {
  const types = request.types ?? [];
  const kinds = types.filter((type) => FILE_KINDS.includes(type));
  const accept = types.filter((type) => !FILE_KINDS.includes(type));
  return {
    mode: request.mode,
    ...(request.multiple ? { multi: true } : {}),
    ...(request.title ? { title: request.title } : {}),
    ...(request.message ? { description: request.message } : {}),
    ...(request.okLabel ? { okLabel: request.okLabel } : {}),
    ...(request.startPath ? { startPath: request.startPath } : {}),
    ...(request.defaultName ? { defaultName: request.defaultName } : {}),
    ...(kinds.length ? { accept: kinds } : {}),
    ...(accept.length ? { fileAccept: accept.join(",") } : {}),
    ...(request.filters?.length
      ? {
          filters: request.filters.map((each) => ({
            label: each.label,
            accept: each.types.join(","),
          })),
        }
      : {}),
    ...(request.parent ? { parent: request.parent } : {}),
    ...(signal ? { signal } : {}),
  };
}

/**
 * The Yore file picker as a platform's file panels: YoreOS binds it. A
 * request opens the picker as a sheet on its window, and `trash` is the Files
 * service's Move to Trash.
 */
export const yoreFilePanelHost: FilePanelHost = {
  // Its browse view (file-picker-browse.ts) is a widget a dialog can hold.
  embeddable: true,
  async pick(request, signal) {
    const picked = await yorePickPath(yorePickerOptions(request, signal));
    if (picked === null) return null;
    return typeof picked === "string" ? [picked] : picked;
  },
  trash(path) {
    return moveToTrash(path);
  },
};

/** What a folder picker answers with no row chosen: the folder it shows, or
 *  null at the computer's root, which holds volumes and is no folder. */
export function shownFolderAnswer(path: string): string | null {
  return path === "/" ? null : path;
}

async function yorePickPath({
  description,
  title,
  mode = "any",
  startPath = "/",
  okLabel = "Choose",
  accept,
  fileAccept: accepted,
  filters = [],
  multi = false,
  defaultName = "",
  parent,
  signal,
}: PickPathOpts = {}): Promise<string | string[] | null> {
  // Lazily pull in the `.ts` deps (see the import-section note above) — safe
  // here because pickPath only runs on user action, long after sw.js controls
  // the page and transpiles `.ts`.
  const [createBrowseView, tk] = await Promise.all([
    loadPickerBrowseView(),
    import("../../../gui/toolkit.ts"),
  ]);
  const { Box, Input, Text, accentColor, dangerColor, foregroundColor, inputColor } = tk;

  let fileAccept = accepted;
  let selectedPaths = new Set<string>();
  let lastSelectedEntry: { path: string | null } | null = null;
  // In 'save' mode, the typed filename — the OK button keys off this
  // instead of a row selection, and the result is the browsed folder + name.
  let nameInput: InputWidget | null = null;
  const typedName = () => (nameInput?.getValue() ?? "").trim();
  /** Says under the field why nothing can be saved by the typed name. */
  let faultText: InstanceType<typeof Text> | null = null;
  // The dialog's primary-button handle (sdk/system/dialog.js's `.primary` — see the
  // module comment above). Assigned once `customDialog(...)` is called, at
  // the end of this function; every reference below is inside a closure
  // that only ever RUNS after that point (user interaction post-mount), so
  // the temporarily-null value here is never actually read.
  let primaryCtl: { setEnabled: (v: boolean) => void; accept: () => void } | null = null;

  // The folder being shown, told by `onNavigate` before the view moves.
  // `updatePrimary` reads it; the answer itself asks the view, whose column
  // mode opens folders without navigating.
  let shownFolder = startPath || "/";
  function updatePrimary() {
    const fault = typedName() ? nameFault(typedName()) : null;
    faultText?.text(fault ?? "").visible(fault !== null);
    const enabled =
      mode === "save"
        ? typedName() !== "" && fault === null
        : selectedPaths.size > 0 ||
          (mode === "directory" && shownFolderAnswer(shownFolder) !== null);
    primaryCtl?.setEnabled(enabled);
  }

  function isEntrySelectable(entry: { type: string; path: string; mime?: string }) {
    if (mode === "directory") return entry.type === "folder";
    if (mode === "file")
      return entry.type !== "folder" && acceptsFile(fileAccept, basename(entry.path), entry.mime);
    if (accept && entry.type !== "folder") return accept.includes(entry.type);
    return true;
  }

  const mobile = isMobile();

  // Save mode: a filename field below the listing (above on mobile so the
  // virtual keyboard never covers it). Navigate folders to pick a destination
  // directory; clicking a file copies its name into the field (for overwrite).
  let savebar: InstanceType<typeof Box> | null = null;
  if (mode === "save") {
    const label = new Box().text("Save As:").foreground(foregroundColor(0.85)).flexNone();
    nameInput = new Input({ bare: true })
      .ariaLabel("File name")
      .growAuto()
      .minW(0)
      .font("inherit")
      .foreground(foregroundColor())
      .background(inputColor())
      .border(accentColor(0.45))
      .focusStyle(new Style().border(accentColor(0.8)).focusRing());
    // Keep desktop's compact padding; on mobile let MOBILE_CONTROL_DEFAULTS.field
    // provide touch-sized 44px height and padding.
    if (!mobile) nameInput.padX(8).padY(4);
    if (defaultName) nameInput.value(defaultName);
    nameInput.onInput(() => {
      updatePrimary();
    });
    faultText = new Text().foreground(dangerColor()).visible(false);
    savebar = new Box()
      .flexCol()
      .flexNone()
      .gap(4)
      .padX(12)
      .padY(8)
      .child(new Box().flexRow().items("center").gap(8).child(label).child(nameInput))
      .child(faultText);
    if (mobile) savebar.borderBottom(accentColor(0.3));
    updatePrimary();
  }

  // The picker's own window once it is open: a sheet the view opens (a
  // neighbor's sign-in) hangs from it, instead of replacing the picker as a
  // second screen modal.
  let pickerDialog: CustomDialog | null = null;
  const view = createBrowseView({
    dialogParent: () => (pickerDialog && customDialogWindow(pickerDialog)) ?? parent ?? null,
    startPath: startPath || "/",
    multi,
    selectableTypes: selectableTypesFor(mode, accept),
    acceptFolders: mode !== "file",
    fileAccept,
    onNavigate: (path) => {
      shownFolder = path;
      selectedPaths = new Set();
      lastSelectedEntry = null;
      updatePrimary();
    },
    onOpenFile: (entry) => {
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
    onSelectionChange: (paths) => {
      selectedPaths = new Set(paths);
      if (mode === "save") {
        // Selecting a file copies its name into the field; the chosen
        // directory is wherever the picker is parked (in column view, the
        // deepest open column). Folders are destinations, not names.
        let last: string | null = null;
        for (const p of paths) last = p;
        if (last && view.entryType(last) !== "folder") nameInput?.value(basename(last));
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

  const wrap = new Box()
    .flexCol()
    .growAuto()
    .minH(0)
    .w("100%")
    .gap(8)
    .font("'VT323', monospace")
    .size(15)
    .foreground(foregroundColor(0.95))
    .normalWhitespace();
  if (savebar && mobile) wrap.child(savebar);
  wrap.child(view.root);
  if (savebar && !mobile) wrap.child(savebar);
  if (description) wrap.child(new tk.Text().text(description).flexNone().padX(8).padY(4));
  if (filters.length > 1)
    wrap.child(
      new Box()
        .flexRow()
        .items("center")
        .flexNone()
        .gap(8)
        .padX(12)
        .padY(4)
        .child(new Box().text("Show:").foreground(foregroundColor(0.85)).flexNone())
        .child(
          new tk.Select(filters.map((filter, i) => ({ value: String(i), label: filter.label })))
            .value("0")
            .ariaLabel("Files to show")
            .minW(0)
            .onChange((value) => {
              fileAccept = filters[Number(value)]?.accept || undefined;
              view.setFileAccept(fileAccept);
            }),
        ),
    );
  else if (fileAccept) wrap.child(new tk.Text().text(`File types: ${fileAccept}`).padX(8).padY(4));

  // Navigation and prefix keys navigate tiles in the listing. Pushed onto
  // the keyboard broker BEFORE customDialog opens, so the dialog's own
  // handler (Enter=confirm / Escape=cancel) sits above us and wins those
  // keys; we only claim the arrows it leaves unhandled.
  const keyNavHandler = (e: KeySample) => {
    if (isTextInput(e)) return false;
    if (
      ![
        "ArrowUp",
        "ArrowDown",
        "ArrowLeft",
        "ArrowRight",
        "Home",
        "End",
        "PageUp",
        "PageDown",
      ].includes(e.key) &&
      !(e.key.length === 1 && !e.ctrl && !e.alt && !e.meta && /\S/.test(e.key))
    )
      return false;
    return view.handleArrowKey({
      key: e.key,
      shiftKey: e.shift,
      altKey: e.alt,
      ctrlKey: e.ctrl,
      metaKey: e.meta,
    });
  };
  const offKeyNav = pushHandler("file-picker-nav", keyNavHandler);

  const dlg = customDialog({
    title: title || defaultTitleFor(mode),
    body: wrap,
    okLabel,
    cancelLabel: "Cancel",
    parent,
    signal,
    growBody: true,
    edgeToEdge: true,
    // The shared frame and resize grip consume the same size and floors.
    resize: { width: 600, height: 460, minWidth: 480, minHeight: 340 },
    // Seed the OK button's initial state: a save needs its default name, a
    // folder picker can answer the folder it opens on, and a file picker has
    // nothing selected yet.
    primaryEnabled:
      mode === "save"
        ? nameFault(defaultName.trim()) === null
        : mode === "directory" && shownFolderAnswer(shownFolder) !== null,
  });
  pickerDialog = dlg;
  // The dialog is live the instant `customDialog(...)` returns — every
  // closure above that reads `primaryCtl` only runs later, on user
  // interaction, so this assignment always lands first.
  primaryCtl = {
    setEnabled: (v: boolean) => {
      dlg.setPrimaryEnabled(v);
    },
    accept: () => {
      dlg.accept();
    },
  };
  // A withdrawn picker never answers, so what follows the await never runs:
  // release the key handler and the view here instead.
  const withdrawn = () => {
    offKeyNav();
    view.destroy();
  };
  signal?.addEventListener("abort", withdrawn, { once: true });
  const ok = await dlg.result();
  signal?.removeEventListener("abort", withdrawn);
  offKeyNav();
  // Read before destroy() drops the column stack.
  const browsedFolder = view.browsedFolder();
  view.destroy();

  // Enter guard: customDialog's Enter handler resolves true even when
  // our primary button is disabled. Treat having no answer as cancel.
  if (!ok) return null;
  if (mode === "save") {
    const fname = typedName();
    if (nameFault(fname)) return null;
    const dir = browsedFolder === "/" ? "" : browsedFolder;
    return `${dir}/${fname}`;
  }
  if (selectedPaths.size === 0) {
    const shown = mode === "directory" ? shownFolderAnswer(browsedFolder) : null;
    return shown !== null && multi ? [shown] : shown;
  }
  if (multi) return [...selectedPaths];
  // Cast: TS's flow analysis can't see the closure assignments above and
  // narrows the initial null; the declared type is the truth here.
  const last = (lastSelectedEntry as { path: string | null } | null)?.path;
  return last || null;
}
