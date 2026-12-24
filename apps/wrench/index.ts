import { documentSaves, type DocumentSaves } from "../../sdk/system/documents/saves.ts";
import type { FileBase } from "../../sdk/system/files.ts";
import * as vfs from "../../sdk/system/files.ts";
// Wrench — a Visual Basic–style form designer and runtime. One IDE window per
// open `.wrench` project (forms + modules in one file), keyed by VFS inode
// (survives renames via followById). This file is the DOM-free lifecycle (the
// no-DOM gate), a copy of Text's document-editor spine: it constructs the
// project store (project-store.ts, one form store each) and hands it to the
// view (view.ts); the pure models are project-model.ts and form-model.ts.

import {
  stat as vfsStat,
  readById,
  patchById,
  write as vfsWrite,
  remove as vfsRemove,
  mkdir as vfsMkdir,
  readBlob as vfsReadBlob,
  moveToTrash as vfsMoveToTrash,
  isWritablePath,
  list as vfsList,
  checkpointById,
  listVersionsById,
  readText as vfsReadText,
  watch as vfsWatch,
} from "../../sdk/system/files.ts";
import { controlsFolder, watchControlPacks, watchLibraries } from "./library-watch.ts";
import * as verbs from "./verbs.ts";
import {
  agreeTo,
  askToRun,
  readRunText,
  readUnasked,
  type RunText,
  changeFromElsewhere,
  editByScript,
  noteSave,
  takeCode,
  type Provenance,
} from "./provenance.ts";
import { madeVersionLabel } from "./made-version.ts";
import { followById } from "../../sdk/system/files/follow.ts";
import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import { errorText, YoreError } from "../../sdk/std/errors.ts";
import { terminalIO } from "../../sdk/wren/runtime/terminal-io.ts";
import { bootPreview, NOT_AGREED, type PreviewAnswer } from "./live-preview.ts";
import {
  editableInstalledCopy,
  snapshotLibraries,
  textRecord,
} from "../../sdk/wren/runtime/libraries.ts";
import { showWindowGroup, hideWindowGroup, destroyWindowGroup } from "../../sdk/system/windows.ts";
import { getAllInstanceWindows } from "../../sdk/system/windows/mount.ts";
import {
  frontmostAppWindow,
  mountToolkitInstanceWindow,
  mountToolkitWindow,
  onAppWindowClose,
} from "../../sdk/system/windows/toolkit-app.ts";
import { makeShareInfo } from "../../sdk/net/yorelink/share.ts";
import { buildJoinUrl } from "../../sdk/net/yorelink/invite.ts";
import type { WrenchShareEntry } from "./share.ts";
import type * as ShareModule from "./share.ts";
import {
  buildDocumentHistoryPanel,
  setDocumentHistoryHost,
} from "../../sdk/system/documents/history.ts";
import {
  notableParticipants,
  peerReadOnlyBanner,
  peerSessionEditable,
  type LinkParticipant,
} from "../../sdk/net/yorelink/collab.ts";
import {
  isDraftPath,
  launchDocumentDialog,
  markDocumentEdited,
  noteDocumentParticipants,
  type DocWin,
  type DocumentCfg,
  type DocumentSourceItem,
} from "../../sdk/system/documents.ts";
import { saveForQuit } from "../../sdk/system/documents/model.ts";
import {
  alertDialog,
  confirmDialog,
  promptDialog,
  openFileDialog,
  saveFileDialog,
} from "../../sdk/system/dialog.ts";
import { customDialog } from "../../sdk/system/dialog.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { computed, effect, signal, untrack, type Signal } from "../../sdk/std/signal.ts";
import { environmentOf } from "../../sdk/gui/environment.ts";
import { Text } from "../../sdk/gui/toolkit.ts";
import { APPS, appFolder, getProc, loadAppModule } from "../../sdk/system/apps.ts";
import { appInstallerHost } from "../../sdk/system/apps/installer.ts";
import {
  installedAppsRoot,
  installedAppPath,
  installedStorePath,
} from "../../sdk/system/apps/installed-paths.ts";
import { createWrenChecker } from "../../sdk/wren/compile-check.ts";
import { createLiveDiagnostics } from "../../sdk/wren/diagnostics.ts";
import {
  checkMayStart,
  mayStart,
  noteAppMade,
  noteScriptEdited,
  wasWrittenHere,
  type AppsRegistry,
} from "../../sdk/system/scripting.ts";
import { openWrenHelp, wrenLibrary, wrenLibraryState } from "../../sdk/wren/language/desktop.ts";
import type { HelpRef } from "../../sdk/wren/language/types.ts";
import { scriptClassFor } from "../../sdk/system/scripting/dictionary.ts";
import { preludeForms, preludeSource } from "../../sdk/wren/runtime/prelude.ts";
import {
  askRuntimeError,
  startRun,
  type RunOutput,
  type RunDiagnostic,
  type RunHandle,
  type RunPause,
  type RunState,
  type WatchValue,
} from "../../sdk/wren/runtime/runtime.ts";
import { editAndContinue } from "../../sdk/wren/runtime/edit-continue.ts";
import {
  createBreakpointStore,
  endTarget,
  handleTestStop,
  refuseDebugSession,
  type BreakpointStore,
  type DebugSessions,
} from "./debug-model.ts";
import { onPageHide } from "../../sdk/system/lifecycle.ts";
import * as screen from "../../sdk/system/screen.ts";
import {
  createWindowInstanceKey,
  getWindowInstance,
  setWindowInstance,
} from "../../sdk/system/windows/state.ts";
import { setWindowHistory, setWindowRevert } from "../../sdk/system/windows/state.ts";
import { buildWrenchView, type WrenchViewHandle, type WrenchViewOpts } from "./view.ts";
import { memoryClipboard } from "./store.ts";
import { createProjectStore, type ProjectStore } from "./project-store.ts";
import type { TestRunDebug, TestRunHandle } from "../../sdk/wren/runtime/testing/runner.ts";
import type { TestFilter } from "../../sdk/wren/runtime/testing/protocol.ts";
import {
  testName,
  testProblemLine,
  testResultLine,
  testStdoutLine,
  unitName,
} from "./tests-output.ts";
import {
  createTestsModel,
  TEST_OUTPUT_SEPARATOR,
  testOutputPlan,
  type TestsModel,
} from "./tests-model.ts";
import { testOutline } from "../../sdk/wren/runtime/testing/test-outline.ts";
import { projectSnapshots, snapshotReview, type SnapshotReview } from "./snapshot-review.ts";
import {
  DEFAULT_PRINT_WHAT,
  printsSomething,
  type PrintWhat,
} from "../../sdk/wren/runtime/print-model.ts";
import {
  blankProject,
  codeOnlyProject,
  documentProject,
  defaultRunTarget,
  emptyProject,
  formAppProject,
  locateLine,
  projectFromRead,
  projectSource,
  serializeProject,
  testById,
  withoutTests,
  type AppEntry,
  type ProjectDoc,
  type SourceUnit,
} from "../../sdk/wren/runtime/project-model.ts";
import type { CodeEditorDiagnostic } from "../../sdk/gui/toolkit.ts";
import {
  SETTINGS_KEY,
  TESTS_ON_SAVE_KEY,
  normalizeSettings,
  parseTestsOnSave,
  testsOnSave,
  withTestsOnSave,
  type WrenchSettings,
} from "./settings.ts";
import { SAVE_DEBOUNCE_MS, pathLabel } from "../../sdk/wren/runtime/form-model.ts";
import { trashedDraftsNotice } from "./draft-recovery.ts";
import { TEMPLATES } from "./sample-catalog.ts";
import { isShippedLibrary } from "./sample-files.ts";
import { packagedProject, takeOneState } from "./make-app.ts";
import { propertyAt } from "../../sdk/std/record.ts";
import { itemAt } from "../../sdk/std/array.ts";

type WinHandle = DocWin;

/** A Run Tests that is loading the runner and the libraries (one per run,
 *  so a stopped run never mistakes a newer one for itself). */
interface TestRunStarting {
  readonly starting: true;
}

interface WrenchEntry extends Provenance {
  win: WinHandle;
  view: WrenchViewHandle;
  store: ProjectStore;
  id: string;
  path: string;
  /** The file's path, for the Explorer's root row and Program.title. */
  pathSignal: Signal<string>;
  readonly saves: DocumentSaves;
  saveTimer: ReturnType<typeof setTimeout> | null;
  /** The libraries its file keeps beside it (a made app's own file). */
  libraries: Record<string, string>;
  unfollow: (() => void) | null;
  unlistenEdit: (() => void) | null;
  /** This designer's one Run, while it lives. */
  run: RunHandle | null;
  runState: Signal<"idle" | RunState>;
  /** The code the running program runs, per form and module id (null
   *  when not running). The editor's code differs from it while an edit
   *  waits to be applied. */
  appliedCode: Signal<ReadonlyMap<string, string> | null>;
  /** Edit and Continue's typing-pause apply. */
  applyTimer: ReturnType<typeof setTimeout> | null;
  /** The question whether it may run, while it is open. */
  asking: Promise<RunText> | null;
  /** The restart reason already reported in Output for a pause apply. */
  restartNoted: string | null;
  /** Live compile checks while typing; a Run's marks between edits. They
   *  check the whole project as the one text it runs as (every module, then
   *  every form); `units` maps that text's lines back to each file. */
  diagnostics: ReturnType<typeof createLiveDiagnostics>;
  units: readonly SourceUnit[];
  /** A YoreLink peer's window: no file behind it, nothing saved. */
  isPeer: boolean;
  /** The YoreLink share-info dialog, while a session lives. */
  shareInfo: ReturnType<typeof makeShareInfo> | null;
  /** The debugger's breakpoints (per file, for the session) and the Run's
   *  stop while in break mode. */
  breakpoints: BreakpointStore;
  pause: Signal<RunPause | null>;
  /** Run ▸ Run Tests, while one runs (only one at a time per window). */
  testRun: TestRunHandle | TestRunStarting | null;
  /** The Tests panel's rows and the ▶ marks' results. */
  tests: TestsModel;
  /** Accept / Reject of the snapshots a test run left for review (the
   *  Tests panel's review); a refusal also goes to Output. */
  snapshots: SnapshotReview;
  /** Show the live checks' marks and the test failures' (the Tests
   *  model's `failureMarks`) together. */
  showMarks(): void;
}

/** Marks on the project's one text → each form's or module's own lines. */
function marksByUnit(
  units: readonly SourceUnit[],
  list: readonly CodeEditorDiagnostic[],
): Map<string, CodeEditorDiagnostic[]> {
  const out = new Map<string, CodeEditorDiagnostic[]>();
  for (const d of list) {
    const at = locateLine(units, d.line);
    if (!at) continue;
    const mine = out.get(at.unit.id) ?? [];
    mine.push({ ...d, line: at.line });
    out.set(at.unit.id, mine);
  }
  return out;
}

/** Each unit's marks with the test failures' added (test files are not in
 *  the project's one text, so these are their only marks). */
function withTestMarks(
  byUnit: Map<string, CodeEditorDiagnostic[]>,
  tests: ReadonlyMap<string, readonly CodeEditorDiagnostic[]>,
): Map<string, CodeEditorDiagnostic[]> {
  for (const [unit, list] of tests) byUnit.set(unit, [...(byUnit.get(unit) ?? []), ...list]);
  return byUnit;
}

/** A Run's per-file marks → lines of the project's one text. */
function combinedMarks(
  units: readonly SourceUnit[],
  list: readonly RunDiagnostic[],
): CodeEditorDiagnostic[] {
  return list.flatMap((d) => {
    const unit = units.find((u) => u.id === d.unit);
    return unit
      ? [{ line: unit.startLine + d.line - 1, message: d.message, severity: "error" as const }]
      : [];
  });
}

/** Every form's and module's code, by id. */
function projectCode(project: ProjectDoc): Map<string, string> {
  return new Map([
    ...project.forms.map((f) => [f.id, f.doc.code] as const),
    ...project.modules.map((m) => [m.id, m.code] as const),
  ]);
}

/** The library files a run has, by path. */
function libraryTexts({ files }: RunText): Map<string, string> {
  return new Map(
    Object.entries(files).flatMap(([path, text]) => (text === null ? [] : [[path, text] as const])),
  );
}

/** Whether the program runs exactly the code the editors hold. */
function runsCurrentCode(
  entry: { store: ProjectStore },
  applied: ReadonlyMap<string, string>,
): boolean {
  const now = projectCode(entry.store.snapshot());
  return now.size === applied.size && [...now].every(([id, code]) => applied.get(id) === code);
}

/** The name the project runs under: its own, or its file's. */
function projectTitle(project: ProjectDoc, path: string): string {
  return project.project.name || pathLabel(path).replace(/\.wrench$/i, "");
}

const wrenchWindowInstanceKey = createWindowInstanceKey<WrenchEntry>("wrench");

/** Edit and Continue: how long typing must pause before an edit applies to
 *  the running program. Longer than the live check's 350 ms, so a half-typed
 *  line is usually already marked by the time it would be compiled. */
const APPLY_DELAY_MS = 800;

const WRENCH_RECORD = { type: "wrench", creator: "wrench" } as const;

/** `localStorage["yore.wrench.draftDebug"]="1"` traces each launch, draft
 *  restore, draft creation and window mount as `[wrench-draft]` lines. */
function draftDebug(...args: unknown[]): void {
  if (storage.get("yore.wrench.draftDebug") === "1") console.debug("[wrench-draft]", ...args);
}

function readSettings(): WrenchSettings {
  try {
    return normalizeSettings(JSON.parse(storage.get(SETTINGS_KEY) ?? "null"));
  } catch {
    return normalizeSettings(null);
  }
}

// mkdir each segment of the parent chain so a lazy-created file can land in a
// nested folder that doesn't exist yet.
async function ensureParentFolders(path: string): Promise<void> {
  const parts = path.split("/").slice(1, -1);
  const home = vfs.folder("home");
  let cur = "";
  for (const seg of parts) {
    cur += "/" + seg;
    if (cur === home) continue;
    try {
      await vfsMkdir(cur);
    } catch (err) {
      const code = (err as { code?: string } | undefined)?.code;
      if (code !== "EEXIST" && code !== "EISDIR") throw err;
    }
  }
}

function liveWindows(): WinHandle[] {
  return getAllInstanceWindows("wrench");
}
function isWinVisible(win: WinHandle): boolean {
  return !win.isMinimized() && !win.isClosed();
}

// Read the record body off VFS (native docs store `body` inline; a file that
// arrived another way — drag-in, terminal — is a generic record whose bytes
// live in a blob).
async function readFileBody(
  id: string,
  path: string,
): Promise<{ file: FileBase; text: string; libraries: Record<string, string> }> {
  const rec = await readById(id);
  const libraries = textRecord(rec["libraries"]);
  if (typeof rec.body === "string") return { file: rec, text: rec.body, libraries };
  const blob = await vfsReadBlob(path);
  return { file: rec, text: await blob.text(), libraries };
}

/** Read + parse, never collapsing a failed read into a blank project. */
async function loadDocument(
  id: string,
  path: string,
): Promise<
  | {
      ok: true;
      project: ProjectDoc;
      file: FileBase | null;
      text: string;
      libraries: Record<string, string>;
    }
  | { ok: false; message: string }
> {
  let outcome: { ok: true; text: string } | { ok: false; error: unknown };
  let read: {
    file: FileBase | null;
    text: string;
    libraries: Record<string, string>;
  } = { file: null, text: "", libraries: {} };
  try {
    read = await readFileBody(id, path);
    outcome = { ok: true, text: read.text };
  } catch (error) {
    console.error("[wrench] load failed:", error);
    outcome = { ok: false, error };
  }
  const parsed = projectFromRead(outcome);
  return parsed.ok ? { ...parsed, ...read } : parsed;
}

export function create() {
  // Closed designers may still be saving or disposing native VMs. Retain
  // those exact completions until this application retires.
  const retirement = new AsyncRetirement();
  // App-wide state every Wrench window shares: ONE designer clipboard (so a
  // paste can land in another open project), the Options, and whether the
  // Format toolbar shows.
  const clipboard = memoryClipboard();
  // What Wrench opens with no window to sheet onto (the startup New Project
  // dialog, launch notices) goes with the app when it is killed or quit.
  const proc = getProc("wrench");
  const settings = signal<WrenchSettings>(readSettings());
  /** Which projects run their tests on save (inode → true). */
  const testsOnSaveMap = () => parseTestsOnSave(storage.get(TESTS_ON_SAVE_KEY));

  function saveSettings(raw: WrenchSettings): void {
    const next = normalizeSettings(raw);
    settings.set(next);
    storage.set(SETTINGS_KEY, JSON.stringify(next));
  }
  let printWhat: PrintWhat = DEFAULT_PRINT_WHAT;
  // The Wren library (core, desktop library, scriptable apps) the language
  // service's hover, completion and declarations read — shared with every
  // Wren editor (sdk/wren/language/desktop.ts) — and the stdlib source the
  // compile checks declare. Loaded once, on demand.
  const library = wrenLibraryState;
  let stdlibSource: Promise<string> | null = null;
  function loadStdlib(): Promise<string> {
    return (stdlibSource ||= import("../../sdk/wren/stdlib.ts").then((m) => m.loadStdlibSource()));
  }
  // The scripting system's per-app classes (Text, Mail…): a control may not
  // take one's name.
  const appClasses: ReadonlySet<string> = new Set(
    Object.keys(APPS).flatMap((id) => {
      if (!(APPS as AppsRegistry)[id]?.verbs) return [];
      const name = scriptClassFor(APPS as AppsRegistry, id);
      return name ? [name] : [];
    }),
  );
  const loadLibrary = (): void => void wrenLibrary();

  const wrenchDocumentCfg: DocumentCfg = {
    app: "wrench",
    type: "wrench",
    appLabel: "Wrench",
    fileIcon: "px-wrench",
    folderIcon: "px-wrench",
    // An empty body parses to a blank Form1 (form-model), so the draft and the
    // desktop New entry both start empty and the manifest stays import-light.
    draftBody: { ...WRENCH_RECORD, body: "" },
    open: (p: string) => openProject(p),
    save: (win) => flushSave(entryOf(win)),
    isSharing: (win) => sharing(entryOf(win)),
    stopSharing: (win) => {
      const entry = entryOf(win);
      return entry && sharing(entry) ? shareMod?.stopSharing(shareEntryOf(entry)) : undefined;
    },
    // The document dialog (New Project at a launch, the New… and Open…
    // document commands): its templates, the installed apps, Help.
    fileAccept: ".wrench,.wap",
    templates: TEMPLATES.map((template) => ({
      ...template,
      draftBody: async () => {
        const body = await templateBody(template.id);
        // Nobody else's text: what the user makes of it is the user's.
        await noteScriptEdited(`template:${template.id}`, "", body).catch((e: unknown) => {
          console.warn("[wrench] could not note the template:", e);
        });
        return { ...WRENCH_RECORD, body };
      },
    })),
    sources: [{ id: "installed", label: "Installed Apps", list: () => installedApps() }],
    help: () => void openHelp(),
  };

  /** A New Project template's source text. */
  async function templateBody(id: string): Promise<string> {
    if (id === "form") return serializeProject(formAppProject());
    if (id === "code") return serializeProject(codeOnlyProject());
    if (id === "document") return serializeProject(documentProject());
    if (id === "terminal") {
      const { terminalProject } = await import("../../sdk/wren/runtime/project-model.ts");
      return serializeProject(terminalProject());
    }
    return serializeProject(emptyProject());
  }

  /** The installed Wrench apps under /Apps: read only, so opening one asks
   *  where to save an editable copy (openProject). */
  async function installedApps(folder = "/Apps"): Promise<DocumentSourceItem[]> {
    const items: DocumentSourceItem[] = [];
    const installer = appInstallerHost();
    if (installer)
      return (await installer.list()).map((app) => ({
        path: app.path,
        title: app.label,
        description: app.description || "Editable Wrench app.",
        icon: app.icon.replace(/^px-/, ""),
        group: app.source ? "Yours" : "Apps",
      }));
    for (const entry of await vfsList(folder)) {
      if (!entry.path) continue;
      if (entry.type === "folder") items.push(...(await installedApps(entry.path)));
      else if (entry.type === "wap") {
        const app = typeof entry.appId === "string" ? propertyAt(APPS, entry.appId) : null;
        const sourceTitle: unknown = entry.label || entry.name || "App";
        const sourceIcon: { base?: string } | null | undefined = entry.icon;
        items.push({
          path: entry.path,
          title: String(sourceTitle),
          description: app?.description || "Editable Wrench app.",
          icon: sourceIcon?.base?.replace(/^px-/, "") || "wrench",
          group: folder === "/Apps" ? "Apps" : folder.slice("/Apps/".length),
        });
      }
    }
    return items;
  }

  let beforeCloseUnsub: (() => void) | null = null;
  let unbindPageHide: (() => void) | null = null;

  function entryOf(win: WinHandle | null | undefined): WrenchEntry | undefined {
    return win ? getWindowInstance(win, wrenchWindowInstanceKey) : undefined;
  }

  function bindLifecycleListeners(): void {
    if (beforeCloseUnsub) return;
    beforeCloseUnsub = onAppWindowClose("wrench", (win) => {
      const entry = entryOf(win);
      if (!entry || win.app() !== "wrench") return;
      // Closing the designer stops its run, its tests and its YoreLink session.
      entry.run?.end();
      stopTests(entry);
      if (sharing(entry))
        retirement.own(import("./share.ts").then((m) => m.stopSharing(shareEntryOf(entry))));
      entry.diagnostics.dispose();
      ownSave(entry);
      entry.unfollow?.();
      entry.unfollow = null;
      entry.unlistenEdit?.();
      entry.unlistenEdit = null;
      // The mounted semantic Window owns the retained view and disposes it
      // when its native frame disconnects (see Text's spine).
    });
    unbindPageHide = onPageHide(() => {
      for (const win of liveWindows()) ownSave(entryOf(win));
    });
  }

  // ── Mount / show ───────────────────────────────────────────────────────
  // Drafts the cold-launch restore could not load, collected so the user
  // hears about them once rather than once per draft. Null outside a restore.
  let unreadableDrafts: string[] | null = null;

  async function show(path?: string): Promise<void> {
    await openProject(path);
  }

  // The cold launch in flight: the draft restore, then the New Project
  // dialog. A launch that arrives meanwhile joins it instead of starting a
  // second one. Two restores mounted every draft twice and shared
  // `unreadableDrafts`, so all but one launch threw; and a second dialog
  // replaces the first, whose launch then fell through to a blank Draft.
  let coldLaunch: Promise<boolean> | null = null;

  /** Open `path` (or, with none, restore the drafts / start a new one).
   *  Resolves whether a window opened, which restoreDrafts counts. */
  async function openProject(path?: string): Promise<boolean> {
    bindLifecycleListeners();
    draftDebug("openProject", path ?? "(launch)", "live", liveWindows().length);
    if (path) {
      const installed = await vfsStat(path);
      const made = (await appInstallerHost()?.list())?.find((app) => app.path === path);
      if (installed && (made || (installed.type === "wap" && installed.writable === false))) {
        const sourceId = made ? made.source : installed.sourceId;
        if (typeof sourceId === "string" && sourceId) {
          const sourcePath = await vfs.pathFor(sourceId);
          if (sourcePath && (await vfsStat(sourcePath))) return openFileAt(sourcePath);
        }
        const title = made?.label ?? pathLabel(path).slice(0, -4);
        const wrenchDocuments = `${vfs.folder("documents")}/Wrench`;
        await vfsMkdir(wrenchDocuments);
        const selectedPath = await saveFileDialog({
          title: "Save a Copy",
          description: "Apps are read-only. Edit a copy.",
          folder: wrenchDocuments,
          name: `${title}.wrench`,
          okLabel: "Save Copy",
        });
        if (!selectedPath) return false;
        const copyName = selectedPath.slice(selectedPath.lastIndexOf("/") + 1);
        const stem = copyName.replace(/\.wrench$/i, "");
        if (!stem || stem === "." || stem === "..") {
          await alertDialog("Choose another file name.", { title: "Save a Copy" });
          return false;
        }
        const copyFolder = selectedPath.slice(0, -copyName.length - 1) || "/";
        if ((await vfsStat(copyFolder))?.writable === false) {
          await alertDialog("Choose another folder. This one is read-only.", {
            title: "Save a Copy",
          });
          return false;
        }
        let copyPath = `${selectedPath.slice(0, -copyName.length)}${stem}.wrench`;
        for (let suffix = 2; await vfsStat(copyPath); suffix++)
          copyPath = `${selectedPath.slice(0, -copyName.length)}${stem} (${String(suffix)}).wrench`;
        let body = await vfsReadText(path);
        const snapshots = installed.libraries;
        if (
          typeof installed.sourcePath === "string" &&
          snapshots &&
          typeof snapshots === "object" &&
          !Array.isArray(snapshots) &&
          Object.keys(snapshots).length
        ) {
          let libraryFolder = copyPath.slice(0, -".wrench".length) + " Libraries";
          for (let suffix = 2; await vfsStat(libraryFolder); suffix++)
            libraryFolder = copyPath.slice(0, -".wrench".length) + ` Libraries (${String(suffix)})`;
          const copy = editableInstalledCopy(
            body,
            installed.sourcePath,
            libraryFolder,
            snapshots as Record<string, string>,
          );
          await vfsMkdir(libraryFolder);
          for (const [libraryPath, text] of copy.libraries)
            await vfsWrite(libraryPath, { type: "wrench", creator: "wrench", body: text });
          body = copy.body;
        }
        await vfsWrite(copyPath, {
          type: "wrench",
          creator: "wrench",
          body,
        });
        // Yore's own app: what the user makes of the copy is the user's.
        const copied = installed.shipped === true ? (await vfsStat(copyPath))?.id : undefined;
        if (copied) await noteScriptEdited(copied, "", body);
        return openFileAt(copyPath);
      }
      return openFileAt(path);
    }
    if (coldLaunch) {
      draftDebug("joining the launch in flight");
      return coldLaunch;
    }
    if (liveWindows().length === 0) {
      coldLaunch = coldStart().finally(() => {
        coldLaunch = null;
      });
      return coldLaunch;
    }
    // Another launch while projects are open: ask again (as at startup).
    if (settings.get().showNewProjectDialog)
      return launchDocumentDialog("wrench", wrenchDocumentCfg, { tab: "new" });
    return openFileAt(await createBlankDraft());
  }

  /** Cold launch: restore every persisted draft as its own window. */
  async function coldStart(): Promise<boolean> {
    const { restoreDrafts } = await import("../../sdk/system/documents.ts");
    unreadableDrafts = [];
    let opened = 0;
    try {
      draftDebug("restore start");
      opened = await restoreDrafts(wrenchDocumentCfg);
      draftDebug("restore opened", opened, "live", liveWindows().length);
    } finally {
      const trashed = unreadableDrafts;
      unreadableDrafts = null;
      if (trashed.length)
        await alertDialog(trashedDraftsNotice(trashed), {
          title: "Wrench",
          signal: proc.signal,
        });
    }
    // A launch always ends with a window: when no draft opened, fall
    // through to a fresh one (this call, so exactly one, whatever failed).
    if (opened > 0 && liveWindows().length > 0) return true;
    // Nothing to restore: ask what to start with, unless that is turned off
    // (Options). Cancel or Help leaves no window, and Wrench quits.
    if (settings.get().showNewProjectDialog)
      return launchDocumentDialog("wrench", wrenchDocumentCfg, { tab: "new" });
    return openFileAt(await createBlankDraft());
  }

  async function createBlankDraft(): Promise<string> {
    const { createDraft } = await import("../../sdk/system/documents.ts");
    const target = await createDraft(wrenchDocumentCfg);
    draftDebug("created blank draft", target);
    return target;
  }

  async function openFileAt(target: string): Promise<boolean> {
    let entryStat = await vfsStat(target).catch(() => null);
    if (!entryStat) {
      if (!isWritablePath(target)) {
        console.warn("[wrench] cannot open missing read-only file:", target);
        return false;
      }
      await ensureParentFolders(target).catch(() => null);
      entryStat = await vfsWrite(target, { ...WRENCH_RECORD, body: "" });
    }
    const id = entryStat.id;
    const startPath = entryStat.path;
    if (id == null || startPath == null)
      throw new Error("Wrench document has no VFS identity or path");

    // The model is built BEFORE the window: index.ts constructs it and hands
    // it to the view. A cache hit (window already open) reuses the entry's.
    const cached = liveWindows()
      .map((w) => entryOf(w))
      .find((e) => e?.id === id);
    draftDebug("mount", startPath, "id", id, cached ? "(cached entry)" : "(new entry)");
    let project: ProjectDoc = blankProject();
    let file: FileBase | null = null;
    let saved = "";
    let libraries: Record<string, string> = {};
    if (!cached) {
      // A failed read must not become a blank Form1. flushSave writes the
      // in-memory model on close, hide, and pagehide, so opening that blank
      // would overwrite the project the read could not load.
      const loaded = await loadDocument(id, startPath);
      if (!loaded.ok) {
        // A draft the user never named (one an older Wrench saved, whose
        // format this one refuses) must not block the app: it goes to the
        // Trash, where it stays recoverable, and the launch carries on.
        if (isDraftPath(wrenchDocumentCfg, startPath)) {
          await trashUnreadableDraft(startPath, id, loaded.message);
          return false;
        }
        await alertDialog(`Wrench can’t open ${pathLabel(startPath)}.\n\n${loaded.message}`, {
          title: "Wrench",
          signal: proc.signal,
        });
        return false;
      }
      project = loaded.project;
      file = loaded.file;
      saved = loaded.text;
      libraries = loaded.libraries;
    }
    const store =
      cached?.store ??
      createProjectStore(project, {
        clipboard,
        reservedNames: appClasses,
        grid: () => settings.get().gridSize,
        snap: () => settings.get().snapToGrid,
        filePath: () => pathSignal.get(),
      });
    const pathSignal = cached?.pathSignal ?? signal(startPath);
    let winRef: WinHandle | null = null;
    let entryRef: WrenchEntry | null = null;
    const runState = cached?.runState ?? signal<"idle" | RunState>("idle");
    const appliedCode = cached?.appliedCode ?? signal<ReadonlyMap<string, string> | null>(null);
    const breakpoints = cached?.breakpoints ?? createBreakpointStore();
    const pause = cached?.pause ?? signal<RunPause | null>(null);
    const tests = cached?.tests ?? createTestsModel();
    tests.testsOnSave.set(testsOnSave(testsOnSaveMap(), id));
    loadLibrary();

    // Leave room for the toolbox and inspector around a form's full design
    // surface. A large form otherwise opens inside the fixed 960px IDE with
    // its right edge (and the bottom of its dock divider) out of view.
    const widestForm = Math.max(0, ...project.forms.map(({ doc }) => doc.form.width));
    const tallestForm = Math.max(0, ...project.forms.map(({ doc }) => doc.form.height));
    const desiredWidth = Math.max(960, widestForm + 440);
    const desiredHeight = Math.max(620, tallestForm + 220);
    const screenWidth = screen.width();
    const screenHeight = screen.height();
    const initialWidth = screenWidth ? Math.min(desiredWidth, screenWidth) : desiredWidth;
    const initialHeight = screenHeight
      ? Math.min(desiredHeight, Math.max(420, screenHeight - 28))
      : desiredHeight;

    const { win, value: view } = await mountToolkitInstanceWindow(
      {
        app: "wrench",
        instanceKey: id,
        title: "wrench:" + id,
        label: pathLabel(startPath),
        document: wrenchDocumentCfg,
        minimized: true,
        width: initialWidth,
        height: initialHeight,
        minWidth: 640,
        minHeight: 420,
        center: desiredWidth > 960 || desiredHeight > 620,
        isolated: true,
      },
      (window) =>
        buildWrenchView(
          window,
          store,
          viewOpts(
            () => winRef,
            () => entryRef,
            runState,
            store,
            pathSignal,
            appliedCode,
            breakpoints,
            pause,
            tests,
            false,
            "wrench:" + id,
            "wrench.layout." + id,
          ),
        ).handle,
    );
    winRef = win;

    // First mount only (cache hits skip straight through — the registry is set).
    if (!getWindowInstance(win, wrenchWindowInstanceKey)) {
      const entry = newEntry({
        win,
        view,
        store,
        id,
        path: startPath,
        saved,
        libraries,
        pathSignal,
        runState,
        appliedCode,
        isPeer: false,
        units: () => entryRef?.units ?? [],
        breakpoints,
        pause,
        tests,
      });
      entry.saves.loaded(file, store.serialize());
      setWindowInstance(win, wrenchWindowInstanceKey, entry);
      entryRef = entry;
      retryPreviews(entry);
      draftDebug("entry set", startPath, "label", win.label());
      checkProject(entry, store.snapshot());
      wireOwnerWindow(entry);
    } else draftDebug("entry kept", startPath, "label", win.label());
    showWindowGroup(win);
    return true;
  }

  async function trashUnreadableDraft(path: string, id: string, message: string): Promise<void> {
    console.warn("[wrench] moving unreadable draft to the Trash:", path, message);
    try {
      await vfsMoveToTrash(path, { id });
    } catch (error) {
      console.error("[wrench] could not trash unreadable draft:", error);
    }
    if (unreadableDrafts) unreadableDrafts.push(message);
    else
      await alertDialog(trashedDraftsNotice([message]), { title: "Wrench", signal: proc.signal });
  }

  /** Open a project another imports (F12) in its own window — at a
   *  module's line for Go to Definition into it. A missing file is said, not
   *  created. */
  async function openLibrary(
    path: string,
    at?: { moduleId: string; line: number; col: number },
  ): Promise<void> {
    if (!(await vfsStat(path).catch(() => null))) {
      await alertDialog(`There is no project at ${path}.`, { title: "Wrench" });
      return;
    }
    if (!(await openProject(path)) || !at) return;
    const entry = liveWindows()
      .map((w) => entryOf(w))
      .find((e) => e?.pathSignal.get() === path);
    entry?.view.showCode(at.moduleId, at.line);
  }

  /** A window's state (an owner's, or a YoreLink peer's). */
  function newEntry(init: {
    win: WinHandle;
    view: WrenchViewHandle;
    store: ProjectStore;
    id: string;
    path: string;
    saved?: string;
    libraries?: Record<string, string>;
    pathSignal: Signal<string>;
    runState: Signal<"idle" | RunState>;
    appliedCode: Signal<ReadonlyMap<string, string> | null>;
    isPeer: boolean;
    units: () => readonly SourceUnit[];
    breakpoints: BreakpointStore;
    pause: Signal<RunPause | null>;
    tests: TestsModel;
  }): WrenchEntry {
    const { store, view } = init;
    /** The live checks' last marks, on the project's one text. */
    let live: readonly CodeEditorDiagnostic[] = [];
    const showMarks = () => {
      view.setDiagnostics(
        withTestMarks(
          marksByUnit(init.units(), live),
          untrack(() => init.tests.failureMarks.get()),
        ),
      );
    };
    const review = snapshotReview(store, init.tests);
    /** A refused review step, said in Output. */
    const told = (refused: string | null): string | null => {
      if (refused) view.output({ kind: "error", text: `// ${refused}` });
      return refused;
    };
    return {
      snapshots: {
        accept: (rowId, name) => told(review.accept(rowId, name)),
        reject: (rowId, name) => told(review.reject(rowId, name)),
        acceptAll: () => {
          const refusals = review.acceptAll();
          for (const refused of refusals) told(refused);
          return refusals;
        },
      },
      win: init.win,
      view,
      store,
      id: init.id,
      path: init.path,
      pathSignal: init.pathSignal,
      // The body only: a made app opened on its own file keeps its launch
      // stamp (creator), icon and Start-menu choice (F10).
      saves: documentSaves(init.win, (body, to) => patchById(init.id, { body }, to), {
        file: init.id,
        // (A running program locks its forms.)
        isBusy: () => isRunning(entryOf(init.win)),
      }),
      saveTimer: null,
      saved: init.saved ?? "",
      libraries: init.libraries ?? {},
      changedElsewhere: false,
      ownText: null,
      scripts: [],
      unasked: false,
      allowedCode: new Map(),
      agreed: false,
      agreedLibraries: new Set(),
      unfollow: null,
      unlistenEdit: null,
      run: null,
      runState: init.runState,
      units: [],
      appliedCode: init.appliedCode,
      applyTimer: null,
      asking: null,
      restartNoted: null,
      isPeer: init.isPeer,
      shareInfo: null,
      testRun: null,
      tests: init.tests,
      showMarks,
      breakpoints: init.breakpoints,
      pause: init.pause,
      diagnostics: createLiveDiagnostics({
        // The checker declares the stdlib and the project's generated
        // object model, so `is Form`, every form's controls, `Forms` and
        // `Printer` resolve as they will at run time. It re-validates
        // whenever the controls change.
        checker: createWrenChecker(async () => {
          const snapshot = store.snapshot();
          const forms = preludeForms(snapshot.forms);
          const parts = preludeForms(snapshot.userControls);
          return `${await loadStdlib()}\n${preludeSource(forms, parts, snapshot.records)}`;
        }),
        publish: (list) => {
          live = list;
          showMarks();
        },
        onFailure: (error) => {
          console.warn("[wrench] compile check failed:", error);
        },
      }),
    };
  }

  /** Check the whole project as the one text it runs as. */
  function checkProject(entry: WrenchEntry, project: ProjectDoc): void {
    const { source, units } = projectSource(project);
    entry.units = units;
    entry.diagnostics.edit(source);
  }

  function viewOpts(
    winOf: () => WinHandle | null,
    entryOf: () => WrenchEntry | null,
    runState: Signal<"idle" | RunState>,
    store: ProjectStore,
    path: Signal<string>,
    appliedCode: Signal<ReadonlyMap<string, string> | null>,
    breakpoints: BreakpointStore,
    pause: Signal<RunPause | null>,
    tests: TestsModel,
    isPeer: boolean,
    dragKey: string,
    layoutKey?: string,
  ): WrenchViewOpts {
    // A test stopped under Debug Test first, else the Run's debugger.
    const runDebug = (): Pick<
      TestRunDebug,
      "resume" | "evaluate" | "children" | "setBreakpoints"
    > | null => {
      const entry = entryOf();
      return testDebug(entry) ?? entry?.run?.debug ?? null;
    };
    const notForTests = (command: string): boolean => {
      const entry = entryOf();
      if (!entry || !testDebug(entry)) return false;
      entry.view.output({
        kind: "info",
        text: `// ${command} is not available while debugging a test.`,
      });
      entry.view.dock.show("output");
      return true;
    };
    const title = computed(() => projectTitle(store.project.get(), path.get()));
    return {
      dragKey,
      layoutKey,
      runState,
      appliedCode,
      onApplyCode: () => {
        const entry = entryOf();
        if (entry) return applyCode(entry, true);
        return;
      },
      library,
      watchLibraries: () =>
        watchLibraries({
          project: store.project,
          path,
          read: (p) => vfsReadText(p).catch(() => null),
          watch: (p, changed) => {
            const w = vfsWatch(p, () => {
              changed();
            });
            return () => {
              w.cancel();
            };
          },
        }),
      watchControlPacks: () =>
        watchControlPacks({
          list: async () =>
            (await vfsList(controlsFolder()).catch(() => [])).flatMap((e) =>
              e.path && /\.wrench$/i.test(e.path) ? [e.path] : [],
            ),
          read: (p) => vfsReadText(p).catch(() => null),
          watch: (changed) => {
            const w = vfsWatch(controlsFolder(), () => {
              changed();
            });
            return () => {
              w.cancel();
            };
          },
        }),
      onOpenLibrary: (p, at) => void openLibrary(p, at),
      projectTitle: title,
      projectPath: path,
      previewBoundValues: bootPreview,
      mayPreview: () => {
        const entry = entryOf();
        return entry ? previewText(entry) : "later";
      },
      previewAgain: previewAgain(store),
      isPeer,
      onMakeApp: () => {
        const entry = entryOf();
        if (entry) return openMakeApp(entry);
        return;
      },
      onRemove: (unit) => {
        const entry = entryOf();
        if (entry) return removeUnit(entry, unit);
        return;
      },
      onRunTests: (filter) => {
        const entry = entryOf();
        if (entry) return runProjectTests(entry, filter);
        return;
      },
      onDebugTest: (filter) => {
        const entry = entryOf();
        if (entry) return debugProjectTest(entry, filter);
        return;
      },
      onTestsOnSave: (on) => {
        const entry = entryOf();
        if (!entry || entry.isPeer) return;
        storage.set(
          TESTS_ON_SAVE_KEY,
          JSON.stringify(withTestsOnSave(testsOnSaveMap(), entry.id, on)),
        );
        entry.tests.testsOnSave.set(on);
      },
      onAcceptSnapshot: (rowId, name) => entryOf()?.snapshots.accept(rowId, name),
      onRejectSnapshot: (rowId, name) => entryOf()?.snapshots.reject(rowId, name),
      onAcceptAllSnapshots: () => entryOf()?.snapshots.acceptAll(),
      onStopTests: () => {
        const entry = entryOf();
        if (entry?.testRun && "stop" in entry.testRun) entry.testRun.stop();
      },
      tests,
      breakpoints,
      pause,
      debug: {
        resume: (action) => runDebug()?.resume(action),
        breakNow: () => {
          const entry = entryOf();
          const tests = testDebug(entry);
          if (tests) {
            if (!tests.breakNow() && entry)
              entry.view.output({ kind: "info", text: "// Break: no test is running." });
            return;
          }
          if (!entry?.run) return;
          if (!entry.run.debug.breakNow())
            entry.view.output({
              kind: "info",
              text: "// Break: the program is waiting for an event.",
            });
        },
        runToCursor: (unit, line) => {
          if (notForTests("Run To Cursor")) return;
          const entry = entryOf();
          if (entry?.run && !entry.run.debug.runToCursor(unit, line))
            entry.view.output({
              kind: "info",
              text: "// Run To Cursor: that line is not in the running program.",
            });
        },
        setNextStatement: (unit, line) => {
          if (notForTests("Set Next Statement")) return;
          const entry = entryOf();
          const debug = entry?.run?.debug;
          if (!entry || !debug) return;
          void debug.setNextStatement(unit, line).then((result) => {
            if (result === "moved") return;
            const why =
              result === "out-of-scope"
                ? "that line is in another block"
                : result === "no-statement"
                  ? "that line has no statement in this procedure"
                  : "the program is not stopped";
            entry.view.output({ kind: "info", text: `// Set Next Statement: ${why}.` });
            entry.view.dock.show("output");
          });
        },
        evaluate: (source, frame) =>
          runDebug()?.evaluate(source, frame) ??
          Promise.resolve({ ok: false, kind: "runtime", message: "The program is not running." }),
        children: (ref) => runDebug()?.children(ref) ?? Promise.resolve([]),
        breakpointsChanged: (lines) => runDebug()?.setBreakpoints(lines),
      },
      onImmediate: (line) => {
        const entry = entryOf();
        if (!entry) return;
        if (entry.run) entry.run.evaluate(line, entry.view.selectedFrame());
        else entry.view.print({ kind: "info", text: "Start the program (F5) to run code in it." });
      },
      onWatchesChanged: () => {
        const entry = entryOf();
        if (entry) refreshWatches(entry);
      },
      pickText: () => pickTextFile(winOf()),
      onRun: (mode, targetId) => {
        const entry = entryOf();
        if (!entry) return;
        const target = targetId ? runTargetById(entry, targetId) : undefined;
        run(entry, mode === "step-into", target);
      },
      onRunEntry: (id) => {
        const entry = entryOf();
        const project = entry?.store.snapshot();
        const target =
          id === null
            ? project && defaultRunTarget(project)
            : project?.project.app.entries.find((item) => item.id === id);
        if (entry && target) run(entry, false, target);
      },
      onEnd: () => {
        endSession(entryOf());
      },
      onRestart: () => {
        const entry = entryOf();
        if (entry) return restart(entry, selectedRunTarget(entry));
        return;
      },
      onHelpClass: (help) => void openHelp(help),
      onAddResource: () => {
        const entry = entryOf();
        if (entry) return addResource(entry);
        return;
      },
      onRemoveResource: (name) => {
        const entry = entryOf();
        if (entry) return removeResource(entry, name);
        return;
      },
      onRejected: (message) => void alertDialog(message, { title: "Wrench" }),
      promptHandlerName: (event, suggestion) =>
        promptDialog(`Method name for ${event}:`, {
          title: "New Handler",
          defaultValue: suggestion,
          okLabel: "Create",
          trim: true,
          parent: winOf(),
        }),
      pickPath: (_key, current) => pickPicture(current, winOf()),
      onOptions: () => {
        const win = winOf();
        if (win) return openOptions(win);
        return;
      },
      onPrint: () => {
        const win = winOf();
        if (win) return openPrint(win);
        return;
      },
      onSave: () => saveNow(entryOf() ?? undefined),
      settings,
      saveSettings,
      historyPanel: (window) => buildDocumentHistoryPanel(window),
      onWindowHistory: (history) => {
        const win = winOf();
        if (win) setWindowHistory(win, history);
      },
      onShareStatusClick: () => entryOf()?.shareInfo?.toggle(),
      onShare: () => {
        const entry = entryOf();
        if (entry) return onShareClick(entry);
        return;
      },
      sharing: computed(() => {
        shareChanged.get();
        return sharing(entryOf() ?? undefined);
      }),
      onPrintSetup: () => {
        const win = winOf();
        if (win) return openPrintSetup(win);
        return;
      },
      onHelp: () => openHelp(),
    };
  }

  /** Insert File: a text file's contents, or null when cancelled/unreadable. */
  async function pickTextFile(parent: WinHandle | null): Promise<string | null> {
    const path = await openFileDialog({
      title: "Insert File",
      folder: vfs.folder("documents"),
      okLabel: "Insert",
      parent,
    });
    if (!path) return null;
    try {
      const blob = await vfsReadBlob(path);
      return await blob.text();
    } catch (error) {
      await alertDialog(`Wrench can’t read ${pathLabel(path)}.\n\n${errorText(error)}`, {
        title: "Insert File",
        parent,
      });
      return null;
    }
  }

  async function pickPicture(current: string, parent: WinHandle | null): Promise<string | null> {
    const folder = current.includes("/") ? current.slice(0, current.lastIndexOf("/")) : "";
    return openFileDialog({
      title: "Choose Picture",
      kinds: ["image"],
      folder: folder || vfs.folder("pictures"),
      okLabel: "Choose",
      parent,
    });
  }

  /** Tools ▸ Options — a sheet on the IDE window; OK stores the settings for
   *  every Wrench window. */
  async function addResource(entry: WrenchEntry): Promise<void> {
    if (isRunning(entry) || entry.store.readOnly.get()) return;
    const path = await openFileDialog({
      title: "Add Resource",
      folder: vfs.folder("documents"),
      okLabel: "Add",
      parent: entry.win,
    });
    if (!path) return;
    try {
      const name = path.slice(path.lastIndexOf("/") + 1);
      const blob = await vfsReadBlob(path);
      if (blob.size > 8 * 1024 * 1024) throw new Error("Resource exceeds 8 MiB.");
      const refused = entry.store.addResource(name, new Uint8Array(await blob.arrayBuffer()));
      if (refused) throw new Error(refused);
      entry.store.openResource(name);
    } catch (error) {
      await alertDialog(errorText(error), { title: "Add Resource", parent: entry.win });
    }
  }

  async function removeResource(entry: WrenchEntry, name: string): Promise<void> {
    if (isRunning(entry) || entry.store.readOnly.get()) return;
    if (
      await confirmDialog(`Remove “${name}” from the project?`, {
        title: "Remove Resource",
        okLabel: "Remove",
        destructive: true,
        parent: entry.win,
      })
    )
      entry.store.removeResource(name);
  }

  async function openOptions(win: WinHandle): Promise<void> {
    const { optionsDialogBody } = await import("./options-view.ts");
    const dialog = optionsDialogBody(settings.get(), () => {
      entryOf(win)?.view.dock.reset();
    });
    const ok = await customDialog({
      title: "Options",
      body: dialog.body,
      okLabel: "OK",
      cancelLabel: "Cancel",
      parent: win,
    }).result();
    if (!ok) return;
    saveSettings(dialog.value());
  }

  /** Print…: Form Image / Code / Form As Text, one print job. The choice is
   *  remembered for the session (every Wrench window). */
  async function openPrint(win: WinHandle): Promise<void> {
    const entry = entryOf(win);
    if (!entry) return;
    const { printDialogBody } = await import("./print-dialog.ts");
    const page = settings.get().page;
    const dialog = printDialogBody(printWhat, page);
    const ok = await customDialog({
      title: "Print",
      body: dialog.body,
      okLabel: "Print",
      cancelLabel: "Cancel",
      parent: win,
    }).result();
    if (ok !== true) return;
    printWhat = dialog.value();
    if (!printsSomething(printWhat)) {
      await alertDialog("Choose the form, the code, or both.", {
        title: "Print",
        parent: win,
      });
      return;
    }
    const project = projectTitle(entry.store.snapshot(), entry.path);
    entry.view.printProject(printWhat, project, { title: project, ...page });
  }

  /** Print Setup…: the page every Wrench printout uses (IDE-wide, stored with
   *  the Options). */
  async function openPrintSetup(win: WinHandle): Promise<void> {
    const { printSetupBody } = await import("./print-dialog.ts");
    const dialog = printSetupBody(settings.get().page);
    const ok = await customDialog({
      title: "Print Setup",
      body: dialog.body,
      okLabel: "OK",
      cancelLabel: "Cancel",
      parent: win,
    }).result();
    if (ok !== true) return;
    saveSettings({ ...settings.get(), page: dialog.value() });
  }

  /** Wrench's help page, or Help's page for a class (Help decides which
   *  page that is: a control's is its toolkit class in the API Reference). */
  async function openHelp(page?: HelpRef): Promise<void> {
    await openWrenHelp(page ?? null, "wrench");
  }

  async function installedCopyFor(
    sourceId: string,
    folder = installedAppsRoot(),
  ): Promise<string | null> {
    for (const item of await vfsList(folder).catch(() => [])) {
      if (item.type === "folder" && item.path) {
        const nested = await installedCopyFor(sourceId, item.path);
        if (nested) return nested;
      } else if (item.sourceId === sourceId && item.path) return installedAppPath(item.path);
    }
    return null;
  }

  /** Make App installs a read-only copy; the Home project remains editable. */
  async function openMakeApp(entry: WrenchEntry): Promise<void> {
    if (isRunning(entry) || entry.isPeer || !entry.store.snapshot().project.defaultTarget) return;
    const [{ makeAppBody }, { madeAppDictionary, madeAppNameProblem }] = await Promise.all([
      import("./make-app-view.ts"),
      import("../../sdk/system/scripting.ts"),
    ]);
    const installer = appInstallerHost();
    const made = (await installer?.list())?.find((app) => app.source === entry.id);
    const installedPath = installer ? null : await installedCopyFor(entry.id);
    const installed = !!installedPath || !!made;
    const project = entry.store.snapshot();
    const fileTitle = pathLabel(entry.path).replace(/\.(wrench|wap)$/i, "");
    const ownIds = new Set(installed ? project.project.app.entries.map((item) => item.id) : []);
    if (made) ownIds.add(made.appId);
    const taken = Object.entries(APPS as Record<string, { label?: string }>)
      .filter(([id]) => !ownIds.has(id))
      .map(([, app]) => app.label ?? "")
      .filter(Boolean);
    const target = project.project.app.entries.find(
      (item) => item.id === project.project.defaultTarget,
    );
    const oldShortcutPath = `${vfs.folder("desktop")}/${project.project.name || fileTitle}`;
    const oldShortcut = await vfs.stat(oldShortcutPath).catch(() => null);
    const dialog = makeAppBody(
      {
        name: project.project.name || fileTitle,
        icon: project.project.icon || "",
        startMenu: target?.startMenu !== false,
        desktop: made
          ? made.onDesktop
          : oldShortcut?.type === "alias" && oldShortcut.target === installedPath,
        target: project.project.defaultTarget || null,
      },
      {
        validate: (name) => madeAppNameProblem(name, taken),
        targets: project.project.app.entries,
      },
    );
    const pending = customDialog({
      title: "Make App",
      body: dialog.body,
      okLabel: installed ? "Update" : "Make",
      cancelLabel: "Cancel",
      extraButtons: installed ? [{ label: "Uninstall", value: "uninstall" }] : [],
      parent: entry.win,
    });
    const gate = effect(() => {
      pending.setPrimaryEnabled(dialog.problem.get() === null);
    });
    const choice = await pending.result();
    gate();
    try {
      if (choice === "uninstall") {
        if (made) await installer?.uninstall(made.id);
        if (installedPath) {
          await vfsRemove(installedStorePath(installedPath));
          if (oldShortcut?.type === "alias" && oldShortcut.target === installedPath)
            await vfsRemove(oldShortcutPath);
        }
        entry.view.output({ kind: "info", text: `// Uninstalled ${fileTitle}.` });
        return;
      }
      if (choice !== true) return;
      const picked = dialog.value();
      const oldBacking = installedPath ? installedStorePath(installedPath) : null;
      const chosen = project.project.app.entries.find((item) => item.id === picked.target);
      const { state, prepared } = await takeOneState({
        save: () => flushSave(entry),
        read: () => {
          const text = entry.store.serialize();
          return text === entry.saved ? { text, project: entry.store.snapshot() } : null;
        },
        prepare: async ({ project: now }) => {
          if (isRunning(entry)) throw new Error("The program is running. End it first.");
          const { packaged, id, category } = packagedProject(now, picked, {
            targetLabel: chosen?.label,
            taken: (other) => !!propertyAt(APPS, other) && !ownIds.has(other),
          });
          const { kind } = packaged.project.app;
          if (installer && kind !== "app")
            throw new Error("A wallpaper or screen saver can’t be installed here.");
          const path = installer ? null : `${appFolder(category)}/${picked.name}.wap`;
          if (path) {
            if (!path.startsWith("/Apps/"))
              throw new Error(`Apps cannot be installed in ${category}.`);
            const collision = await vfs.stat(path);
            if (collision && path !== installedPath)
              throw new Error(`An app already exists at ${path}.`);
          }
          const libraries = await snapshotLibraries(packaged, entry.path, async (libraryPath) =>
            vfsReadText(libraryPath).catch(() => null),
          );
          if (libraries.problems.length)
            throw new Error(
              `Libraries: ${libraries.problems.map((problem) => problem.message).join("; ")}`,
            );
          return { packaged, id, category, path, libraries };
        },
        take: (_state, { packaged }) => {
          entry.store.restore(packaged, "Make App");
        },
      });
      const { packaged, id, category, path, libraries } = prepared;
      const { icon, description, keywords } = packaged.project;
      const appIcon = icon ? (icon.startsWith("px-") ? icon : `px-${icon}`) : "px-wrench";
      await entry.saves.save(serializeProject(packaged));
      const text = serializeProject(withoutTests(packaged));
      const imported: string[] = [];
      for (const [at, library] of Object.entries(libraries.texts))
        if (!(await isKnownLibrary(entry, at, library))) imported.push(library);
      const from = { text: state.text, libraries: entry.libraries, imported };
      await noteAppMade(id, text, libraries.texts, from);
      if (installer) {
        const now = await installer.install({
          id,
          label: picked.name,
          icon: appIcon,
          ...(description ? { description } : {}),
          ...(keywords ? { keywords } : {}),
          category,
          startMenu: picked.startMenu,
          onDesktop: picked.desktop,
          body: text,
          libraries: libraries.texts,
          source: entry.id,
          dictionary: madeAppDictionary(packaged.project.app, id),
        });
        // Under another id it would be a second app.
        if (made && made.id !== now.id) await installer.uninstall(made.id);
        entry.view.output({
          kind: "info",
          text: `// ${made ? "Updated" : "Installed"} ${picked.name}: ${now.path}`,
        });
        if (made) await keepMadeVersion(entry, picked.name);
        return;
      }
      if (!path) return;
      const backingPath = installedStorePath(path);
      await ensureParentFolders(backingPath);
      await vfsWrite(backingPath, {
        type: "wap",
        launchable: true,
        creator: "wrench",
        mime: "application/x-yore-wap",
        // A made app carries no tests; the project (body above) keeps them.
        body: text,
        appId: id,
        label: picked.name,
        icon: { base: appIcon },
        sourceId: entry.id,
        sourcePath: entry.path,
        libraries: libraries.texts,
      });
      if (oldBacking && oldBacking !== backingPath) await vfsRemove(oldBacking);
      const shortcut = `${vfs.folder("desktop")}/${picked.name}`;
      if (
        oldShortcut?.type === "alias" &&
        oldShortcut.target === installedPath &&
        shortcut !== oldShortcutPath
      )
        await vfsRemove(oldShortcutPath);
      if (picked.desktop && !(await vfs.stat(shortcut))) await vfs.mkAlias(shortcut, path);
      if (!picked.desktop && (await vfs.stat(shortcut))?.target === path)
        await vfs.remove(shortcut);
      entry.view.output({
        kind: "info",
        text: `// ${installed ? "Updated" : "Installed"} ${picked.name}.`,
      });
      if (installed) await keepMadeVersion(entry, picked.name);
    } catch (error) {
      await alertDialog(error instanceof Error ? error.message : String(error), {
        title: "Make App",
        parent: entry.win,
      });
    }
  }

  /** Name the file's current state after a make. The app was built from
   *  the project as it is now, so save it first; then that state is the one
   *  the version keeps. */
  async function keepMadeVersion(entry: WrenchEntry, appName: string): Promise<void> {
    if (entry.isPeer || !isWritablePath(entry.path)) return;
    try {
      await flushSave(entry);
      const labels = (await listVersionsById(entry.id)).map((v) => v.label);
      await checkpointById(entry.id, { label: madeVersionLabel(appName, labels) });
    } catch (e) {
      console.warn("[wrench] could not keep the made version:", e);
    }
  }

  /** Remove a form, module, test file or Record from the project, after
   *  asking (VB6 asks too; it is not an undo step). */
  async function removeUnit(entry: WrenchEntry, unit: string): Promise<void> {
    if (isRunning(entry)) return;
    const project = entry.store.snapshot();
    const test = testById(project, unit);
    if (test) {
      const ok = await confirmDialog(`Remove the test ${test.name} from the project?`, {
        title: "Remove",
        okLabel: "Remove",
        destructive: true,
        parent: entry.win,
      });
      if (ok) entry.store.removeTest(unit);
      return;
    }
    const form = project.forms.find((f) => f.id === unit);
    const control = project.userControls.find((u) => u.id === unit);
    const mod = project.modules.find((m) => m.id === unit);
    const record = project.records.find((r) => r.id === unit);
    if (record) {
      const ok = await confirmDialog(`Remove the Record ${record.name} from the project?`, {
        title: "Remove",
        okLabel: "Remove",
        destructive: true,
        parent: entry.win,
      });
      if (ok) entry.store.removeRecord(unit);
      return;
    }
    let name: string;
    if (form) name = form.doc.form.name;
    else if (control) name = control.doc.form.name;
    else if (mod) name = mod.name;
    else return;
    const placed = control
      ? [...project.forms, ...project.userControls].reduce(
          (n, f) => n + f.doc.controls.filter((c) => c.type === name).length,
          0,
        )
      : 0;
    const ok = await confirmDialog(
      form
        ? `Remove the form ${name} and its code?`
        : control
          ? `Remove the UserControl ${name} and its code?${
              placed
                ? ` Forms use it in ${String(placed)} ${placed === 1 ? "place" : "places"}.`
                : ""
            }`
          : `Remove the module ${name} and its code?`,
      { title: "Remove", okLabel: "Remove", destructive: true, parent: entry.win },
    );
    if (!ok) return;
    if (form || control) {
      const message = form ? entry.store.removeForm(unit) : entry.store.removeUserControl(unit);
      if (message) {
        await alertDialog(message, { title: "Wrench", parent: entry.win });
        return;
      }
    } else entry.store.removeModule(unit);
    entry.breakpoints.drop(unit);
  }

  function wireOwnerWindow(entry: WrenchEntry): void {
    // The dirty flag drives the close prompt and the draft-promotion rules;
    // markDocumentEdited is idempotent, so every user edit may report.
    entry.store.onRemote(() => {
      changeFromElsewhere(entry);
    });
    entry.unlistenEdit = entry.store.onEdit((project, info) => {
      markDocumentEdited(entry.win);
      scheduleSave(entry);
      checkProject(entry, project);
      // Edit and Continue: a code edit while running applies after a pause.
      // Another peer's edit does not: each peer runs its own copy, and a
      // change reaches a running program only when this peer applies it.
      if (entry.run && !info.remote) scheduleApply(entry);
    });
    // The window's Undo/Redo and the History panel. The Code tab in front
    // owns its editor's history; the designer the active form's model
    // history. The view reports each swap (onWindowHistory); this installs
    // the one it has now.
    setWindowHistory(entry.win, entry.view.history.get());
    // History is a dock panel here: doc.history shows it in place.
    setDocumentHistoryHost(entry.win, () => void entry.view.dock.show("history"));
    // "Revert to ▸" (doc.revert) / the History panel's Restore (VFS version
    // history): the chrome has recorded the step; reload through the same
    // parse path as an open and take it as that step's change. Off while
    // running (the forms are locked) and while shared (a whole-project
    // restore would clobber the other peers' work).
    setWindowRevert(entry.win, {
      enabled: () => isWritablePath(entry.path) && !isRunning(entry) && !sharing(entry),
      flush: () => flushSave(entry),
      apply: async ({ ifUnedited, replacing } = {}) => {
        const shown = entry.store.serialize();
        const loaded = await loadDocument(entry.id, entry.path);
        if (ifUnedited) {
          if (!loaded.ok) throw new Error(loaded.message);
          // (What was edited is saved in a moment, and that asks whose stays.)
          if (!loaded.text.trim() || entry.saveTimer || entry.store.serialize() !== shown) return;
          if (serializeProject(loaded.project) === shown) {
            entry.saves.loaded(loaded.file, shown);
            return;
          }
        }
        if (loaded.ok) {
          if (replacing?.() === false) return;
          const { run } = entry;
          if (run) {
            run.end();
            await run.ended;
          }
          changeFromElsewhere(entry);
          entry.store.restore(
            loaded.project,
            replacing ? { label: "File changed", joins: true } : "Restore",
          );
          entry.saves.loaded(loaded.file, entry.store.serialize());
          checkProject(entry, loaded.project);
        } else
          await alertDialog(`Wrench can’t read that version.\n\n${loaded.message}`, {
            title: "Wrench",
          });
      },
    });
    entry.unfollow = followById(vfs, entry.id, {
      onPath: (newPath) => {
        if (newPath == null) return; // move events always carry `to`
        entry.path = newPath;
        entry.pathSignal.set(newPath);
        entry.win.title(pathLabel(newPath));
      },
      onGone: () => {
        entry.run?.end();
        hideWindowGroup(entry.win);
        entry.unfollow?.();
        entry.unfollow = null;
      },
    });
  }

  // ── YoreLink ───────────────────────────────────────────────────────────
  // The same spine as Text and Slide: the titlebar menu's "YoreLink…" starts
  // hosting and opens the share-info sheet; the status bar chip toggles it;
  // an invite (wrench:join?…) opens a transient peer window that stays read
  // only until a verified host is present. The project syncs through
  // share.ts (collab-sync.ts); each peer runs its own copy.
  let shareMod: typeof ShareModule | null = null;
  async function loadShare(): Promise<typeof ShareModule> {
    return (shareMod ??= await import("./share.ts"));
  }
  const shareEntries = new WeakMap<WrenchEntry, WrenchShareEntry>();
  function shareEntryOf(entry: WrenchEntry): WrenchShareEntry {
    let shared = shareEntries.get(entry);
    if (!shared) {
      shared = {
        win: entry.win,
        store: entry.store,
        role: entry.isPeer ? "peer" : "host",
        setCodeCollaboration: (provider) => {
          entry.view.setCodeCollaboration(provider);
        },
        onSyncError: (error) => {
          entry.view.output({
            kind: "error",
            text: `YoreLink: couldn’t read a change from the session: ${
              error instanceof Error ? error.message : String(error)
            }`,
          });
        },
      };
      shareEntries.set(entry, shared);
    }
    return shared;
  }
  /** Bumped whenever a session starts, changes or stops: the YoreLink
   *  command's label reads `sharing` again. */
  const shareChanged = signal(0);
  const noteShareChange = () => {
    shareChanged.set(untrack(() => shareChanged.get()) + 1);
  };
  function sharing(entry: WrenchEntry | undefined): boolean {
    return !!entry && !!shareMod?.isSharing(shareEntryOf(entry));
  }

  // y-session's status payload (yorelink-doc forwards it whole, role pinned).
  interface ShareStatusPayload {
    readonly role: "host" | "peer";
    readonly state: string;
    readonly memberCount: number;
    readonly hostName: string;
    readonly hostDocName: string;
    readonly hostProblem: string;
    readonly participants?: readonly LinkParticipant[];
  }

  // Forward the WHOLE payload to the chip and the info sheet — never
  // destructure-and-rebuild (that drops participants and hostDocName).
  function onShareStatus(entry: WrenchEntry, s: ShareStatusPayload): void {
    noteShareChange();
    entry.view.setShareStatus(s);
    entry.shareInfo?.update(s);
    // The file's history records who took part in this session.
    if (s.role === "host" && s.participants?.length) {
      noteDocumentParticipants(entry.win, notableParticipants(s.participants));
    }
    if (s.role !== "peer") return;
    if (s.hostDocName) {
      entry.win.title(s.hostDocName);
      entry.pathSignal.set(s.hostDocName);
    }
    // A peer edits only while a verified host is connected.
    entry.store.readOnly.set(!peerSessionEditable(s.state));
    entry.view.setBanner(peerReadOnlyBanner(s.state, s.hostProblem));
  }

  function onShareStopped(entry: WrenchEntry): void {
    noteShareChange();
    entry.shareInfo?.close();
    entry.shareInfo = null;
    entry.view.clearShareStatus();
    entry.view.setBanner(null);
    if (!entry.isPeer) entry.store.readOnly.set(false);
  }

  async function onShareClick(entry: WrenchEntry): Promise<void> {
    const mod = await loadShare();
    const shared = shareEntryOf(entry);
    if (mod.isSharing(shared)) {
      await mod.stopSharing(shared);
      noteShareChange();
      return;
    }
    const link = await mod.startHost(shared, {
      onStatus: (s) => {
        onShareStatus(entry, s as ShareStatusPayload);
      },
      onStop: () => {
        onShareStopped(entry);
      },
    });
    noteShareChange();
    if (!link) return;
    entry.shareInfo = makeShareInfo({
      app: "wrench",
      role: "host",
      link,
      parentWin: entry.win,
      onStop: () => {
        retirement.own(mod.stopSharing(shared));
      },
    });
    await entry.shareInfo.open();
  }

  /** Join a session: a fresh window with no file and no doc.* commands, read
   *  only until the host is verified. */
  async function mountPeerWindow(descriptor: {
    roomId: string;
    secret: string;
    hostPubkey: string;
  }): Promise<void> {
    bindLifecycleListeners();
    loadLibrary();
    const store = createProjectStore(blankProject(), {
      clipboard,
      reservedNames: appClasses,
      grid: () => settings.get().gridSize,
      snap: () => settings.get().snapToGrid,
    });
    store.readOnly.set(true);
    const pathSignal = signal("");
    const runState = signal<"idle" | RunState>("idle");
    const appliedCode = signal<ReadonlyMap<string, string> | null>(null);
    // Breakpoints are this peer's own (session state, never synced).
    const breakpoints = createBreakpointStore();
    const pause = signal<RunPause | null>(null);
    const tests = createTestsModel();
    let winRef: WinHandle | null = null;
    let entryRef: WrenchEntry | null = null;
    const { win, value: view } = await mountToolkitWindow(
      {
        app: "wrench",
        title: "wrench-peer:" + (descriptor.hostPubkey.slice(0, 8) || "session"),
        label: "Connecting…",
        minimized: true,
        width: 960,
        height: 620,
        minWidth: 640,
        minHeight: 420,
        isolated: true,
      },
      (window) =>
        buildWrenchView(
          window,
          store,
          viewOpts(
            () => winRef,
            () => entryRef,
            runState,
            store,
            pathSignal,
            appliedCode,
            breakpoints,
            pause,
            tests,
            true,
            // One key per session: tab ids are per project, so two peer
            // windows sharing a key would take each other's panes.
            "wrench-peer:" + descriptor.roomId,
          ),
        ).handle,
    );
    if (!view) return;
    winRef = win;
    const entry = newEntry({
      win,
      view,
      store,
      id: "",
      path: "",
      pathSignal,
      runState,
      appliedCode,
      isPeer: true,
      units: () => entryRef?.units ?? [],
      breakpoints,
      pause,
      tests,
    });
    setWindowInstance(win, wrenchWindowInstanceKey, entry);
    entryRef = entry;
    retryPreviews(entry);
    checkProject(entry, store.snapshot());
    store.onRemote(() => {
      changeFromElsewhere(entry);
    });
    entry.unlistenEdit = store.onEdit((project, info) => {
      checkProject(entry, project);
      if (entry.run && !info.remote) scheduleApply(entry);
    });
    setWindowHistory(win, view.history.get());
    setDocumentHistoryHost(win, () => void view.dock.show("history"));
    view.setBanner(peerReadOnlyBanner("connecting"));
    showWindowGroup(win);

    const mod = await loadShare();
    const shared = shareEntryOf(entry);
    entry.shareInfo = makeShareInfo({
      app: "wrench",
      role: "peer",
      parentWin: win,
      link: buildJoinUrl({
        scheme: "wrench",
        secret: descriptor.secret,
        hostPubkey: descriptor.hostPubkey,
      }),
      onStop: () => {
        retirement.own(mod.stopSharing(shared));
      },
    });
    try {
      await mod.startPeer(shared, descriptor, {
        onStatus: (s) => {
          onShareStatus(entry, s as ShareStatusPayload);
        },
        onStop: () => {
          entry.shareInfo?.close();
          entry.shareInfo = null;
          entry.run?.end();
          // The peer window has no file behind it: the session was its content.
          try {
            destroyWindowGroup(win);
          } catch {
            /* already gone */
          }
        },
      });
    } catch (error) {
      console.error("[wrench] peer join failed:", error);
    }
  }

  /** `wrench:join?s=…&k=…` — an invite; anything else just opens Wrench. */
  async function openUrl(url: unknown): Promise<void> {
    const u = url instanceof URL ? url : null;
    const { acceptInvite } = await import("../../sdk/net/yorelink/accept.ts");
    const invite = u ? await acceptInvite(u, "Wrench") : null;
    if (invite === "declined") return;
    if (!invite) {
      await show();
      return;
    }
    await mountPeerWindow(invite);
  }

  // ── Run / End / Restart ────────────────────────────────────────────────
  function runTargetById(entry: WrenchEntry, id: string): AppEntry | undefined {
    return entry.store.snapshot().project.app.entries.find((item) => item.id === id);
  }

  function selectedRunTarget(entry: WrenchEntry): AppEntry | undefined {
    const id = entry.view.selectedRunTarget();
    return id ? runTargetById(entry, id) : undefined;
  }

  function isRunning(entry: WrenchEntry | undefined): boolean {
    return entry?.run !== null && entry?.run !== undefined;
  }

  // ── Run ▸ Run Tests: the project's test files, results in Output ───────

  /** The debugger of a Debug Test run, while one runs in this window. */
  function testDebug(entry: WrenchEntry | null | undefined): TestRunDebug | null {
    const run = entry?.testRun;
    return run && "debug" in run ? run.debug : null;
  }

  /** Debug Test: the tests the filter selects, under the debugger in the
   *  test worker and in each program a test boots. The window's breakpoints
   *  stop — a test file's, a form's or a module's — and so does a failure
   *  or an error in the program's code. Break mode shows in Locals, Call
   *  Stack and Watches as a Run's does, in whichever VM is stopped. */
  function debugProjectTest(entry: WrenchEntry, filter: TestFilter): Promise<void> {
    if (refuseSession(entry, "debug-test")) return Promise.resolve();
    return runProjectTests(entry, filter, { debug: true });
  }

  /** What this window runs, as the one-debugger rule reads it. */
  function sessionsOf(entry: WrenchEntry): DebugSessions {
    return {
      run: isRunning(entry) || entry.runState.get() === "starting",
      debugTest: entry.tests.debugging.get(),
    };
  }

  /** One debug session per window: says why in Output when `want` may not
   *  start now. */
  function refuseSession(entry: WrenchEntry, want: "run" | "debug-test"): boolean {
    const why = refuseDebugSession(want, sessionsOf(entry));
    if (!why) return false;
    entry.view.output({ kind: "info", text: why });
    entry.view.dock.show("output");
    return true;
  }

  /** End (toolbar, Shift+F5's first half, scripting): a test under Debug
   *  Test stops (its summary still lands) and break mode ends; else the
   *  program ends. */
  function endSession(entry: WrenchEntry | null | undefined): void {
    if (!entry) return;
    const target = endTarget(sessionsOf(entry));
    if (target === "run") entry.run?.end();
    if (target !== "debug-test") return;
    if (entry.testRun && "stop" in entry.testRun) entry.testRun.stop();
    entry.pause.set(null);
  }

  function stopTests(entry: WrenchEntry): void {
    if (entry.testRun && "stop" in entry.testRun) entry.testRun.stop();
    entry.testRun = null;
    entry.tests.debugging.set(false);
  }

  function runProjectTests(
    entry: WrenchEntry,
    filter?: TestFilter | readonly TestFilter[],
    how: { debug?: boolean; onSave?: boolean } = {},
  ): Promise<void> {
    const completion = runProjectTestsBody(entry, filter, how);
    retirement.own(completion);
    return completion;
  }

  async function runProjectTestsBody(
    entry: WrenchEntry,
    filter?: TestFilter | readonly TestFilter[],
    how: { debug?: boolean; onSave?: boolean } = {},
  ): Promise<void> {
    if (entry.testRun) return;
    const plan = testOutputPlan({ onSave: !!how.onSave, programRunning: isRunning(entry) });
    if (!entry.store.snapshot().tests.length) {
      if (!plan.sayNoTests) return;
      entry.view.dock.show("output").activatePanel("output");
      entry.view.output({
        kind: "info",
        text: "// No tests. Add one with Add Test in the title palette.",
      });
      return;
    }
    if (plan.raise) entry.view.dock.show("tests").activatePanel("tests");
    const isFilterList = (
      value: TestFilter | readonly TestFilter[],
    ): value is readonly TestFilter[] => Array.isArray(value);
    const filters = filter === undefined ? undefined : isFilterList(filter) ? filter : [filter];
    let mine: TestRunHandle | TestRunStarting = { starting: true };
    entry.testRun = mine;
    if (how.debug) entry.tests.debugging.set(true);
    /** Writes to Output only while this run is still the window's: a closed
     *  window or a stopped run hears nothing more. */
    const show = (line: RunOutput | null) => {
      if (line && entry.testRun === mine) entry.view.output(line);
    };
    const model = entry.tests;
    let begun = false;
    let stopped = false;
    const wasStopped = () => stopped;
    /** A Run-time error sheet still up when the run ends goes with it. */
    const sheets = new AbortController();
    try {
      // A test runs the program: that asks as a start does. Tests on save
      // never ask.
      const made = await (how.onSave ? unaskedRunText(entry) : allowedRunText(entry));
      if (!made) {
        show({ kind: "info", text: `// The tests did not run. ${NOT_AGREED}` });
        return;
      }
      const { project: snapshot } = made;
      const { runTests } = await import("../../sdk/wren/runtime/testing/runner.ts");
      // Closed (or stopped) while the runner loaded.
      if (entry.testRun !== mine) return;
      if (plan.clear) entry.view.clearOutput();
      if (plan.separator) show({ kind: "info", text: TEST_OUTPUT_SEPARATOR });
      const firstFilter = filters?.length === 1 ? itemAt(filters, 0) : undefined;
      const only = firstFilter && !firstFilter.path ? testName(snapshot, firstFilter.file) : null;
      show({
        kind: "info",
        text: `// Running ${filters && !only ? "the selected tests" : `tests${only ? ` in ${only}` : ""}`}…`,
      });
      // The rows come from each file's outline now; with filters only theirs
      // go pending. The last run's failure marks go with it.
      model.begin(
        snapshot.tests.map((t) => ({ file: t.id, name: t.name, outline: testOutline(t.code) })),
        filters,
      );
      begun = true;
      // The tests this run re-runs lose their failure marks; others keep theirs.
      entry.showMarks();
      const handle = runTests({
        project: snapshot,
        files: snapshot.tests.map((t) => ({ id: t.id, name: t.name, code: t.code })),
        filter: filters,
        file: entry.path,
        // The runner reports any that do not resolve.
        libraries: libraryTexts(made),
        onResult: (r) => {
          model.result(r);
          if (r.failure?.line) entry.showMarks();
          show(testResultLine(snapshot, r));
        },
        onOutput: (text) => {
          show(testStdoutLine(text));
        },
        onProblem: (p) => {
          show(testProblemLine(snapshot, p));
        },
        onWaiting: () => {
          model.waiting();
        },
        // Each snapshot is the resource snapshots/<name>.png: a new one is
        // added to the project (and saved with it).
        snapshots: projectSnapshots(entry.store),
        ...(how.debug
          ? {
              debug: {
                breakpoints: entry.breakpoints.lines.get(),
                // As a Run's stop: a breakpoint or step enters break mode; a
                // failing Expect first shows the Run-time error sheet.
                onPause: (pause) => {
                  if (entry.testRun !== mine) return;
                  // A test file's stop, or one in the program it drives.
                  const nameOf = (unit: string) =>
                    testById(snapshot, unit) ? testName(snapshot, unit) : unitName(snapshot, unit);
                  void handleTestStop(pause, nameOf, {
                    ask: (message, where) =>
                      askRuntimeError({
                        title: projectTitle(snapshot, entry.path),
                        message,
                        where,
                        parent: entry.win,
                        signal: sheets.signal,
                      }),
                    enterBreak: (at) => {
                      entry.pause.set(at);
                      refreshWatches(entry);
                    },
                    resume: () => handle.debug?.resume("continue"),
                    end: () => {
                      if ("stop" in mine) mine.stop();
                    },
                    current: () => entry.testRun === mine && handle.debug?.paused() === pause,
                  });
                },
              },
            }
          : {}),
      });
      // Continue and the steps leave break mode: the panels clear until the
      // next stop.
      const handleDebug = handle.debug;
      const debug: TestRunDebug | null = handleDebug && {
        ...handleDebug,
        resume(action) {
          entry.pause.set(null);
          handleDebug.resume(action);
        },
      };
      // The panel's Stop ends the run but keeps it this window's, so its
      // summary (what ran before Stop) still lands.
      retirement.own(handle.done);
      entry.testRun = mine = {
        done: handle.done,
        debug,
        stop() {
          stopped = true;
          handle.stop();
        },
      };
      const summary = await handle.done;
      model.finish(summary);
      begun = false;
      // A stopped run (the window closed) sums nothing up: show() drops it.
      show({
        kind: summary.failed ? "error" : "info",
        text: `// ${wasStopped() ? "Stopped. " : ""}${String(summary.passed)} passed, ${String(summary.failed)} failed, ${String(summary.skipped)} skipped (${String(Math.round(summary.ms))} ms)`,
      });
    } catch (error) {
      // The user just said no.
      if (error instanceof YoreError && error.code === "CANCELLED") return;
      show({
        kind: "error",
        text: `// Couldn’t run the tests: ${error instanceof Error ? error.message : String(error)}`,
      });
    } finally {
      // Never leave the panel saying "Running…".
      sheets.abort();
      if (begun) model.finish({ passed: 0, failed: 0, skipped: 0, newSnapshots: 0, ms: 0 });
      if (entry.testRun === mine) {
        entry.testRun = null;
        // Break mode ends with the run (no program runs beside a Debug Test).
        if (how.debug) {
          entry.pause.set(null);
          entry.tests.debugging.set(false);
        }
      }
    }
  }

  /** Whether nobody has to be asked about a library: the project's own file
   *  keeps it, so it is known with that, or it came with Yore. */
  async function isKnownLibrary(entry: WrenchEntry, path: string, text: string): Promise<boolean> {
    if (entry.libraries[path] === text) return true;
    if (await isShippedLibrary(environmentOf(entry.win).services.assets, path, text)) return true;
    return path.startsWith("/Apps/") && (await vfs.stat(path).catch(() => null))?.shipped === true;
  }

  /** What the project is made of now. */
  function runTextOf(entry: WrenchEntry): Promise<RunText> {
    return readRunText(
      { text: entry.store.serialize(), project: entry.store.snapshot(), path: entry.path },
      (path) => vfsReadText(path).catch(() => null),
      (path, text) => isKnownLibrary(entry, path, text),
    );
  }

  /** The project with the libraries its file keeps; an import by itself. */
  function partOf(entry: WrenchEntry, path: string | null, text: string) {
    return path === null ? { text, libraries: entry.libraries } : { text };
  }

  /** Whether nobody has to be asked about the project (null) or a library as
   *  they are now: the user's or Yore's, or allowed always or in this window.
   *  A Never stands above all of it. */
  function knownIn(entry: WrenchEntry): (path: string | null, text: string) => Promise<boolean> {
    const { assets } = environmentOf(entry.win).services;
    return async (path, text) => {
      const part = partOf(entry, path, text);
      try {
        const answer = await mayStart(part);
        if (answer !== "ask") return answer === "yes";
        if (path === null ? entry.agreed : entry.agreedLibraries.has(text)) return true;
        if (await wasWrittenHere(part)) return true;
      } catch (error) {
        console.warn("[wrench] not known whose the project is:", error);
        return false;
      }
      return path === null && isShippedLibrary(assets, entry.path, text);
    };
  }

  /** What the project is made of now when all of it may run with nobody asked,
   *  else null: for what starts by itself. */
  function unaskedRunText(entry: WrenchEntry): Promise<RunText | null> {
    return readUnasked(
      entry,
      () => entry.store.serialize(),
      () => runTextOf(entry),
      knownIn(entry),
    );
  }

  /** What the designer may boot for a preview. */
  async function previewText(entry: WrenchEntry): Promise<PreviewAnswer> {
    const made = await unaskedRunText(entry);
    return made ? { project: made.project, libraries: libraryTexts(made) } : "no";
  }

  /** Previews that were not allowed look again: the user said yes, or the
   *  project is theirs by now. By project, for its view is there first. */
  const previewsAgain = new WeakMap<ProjectStore, Signal<number>>();
  function previewAgain(store: ProjectStore): Signal<number> {
    let again = previewsAgain.get(store);
    if (!again) previewsAgain.set(store, (again = signal(0)));
    return again;
  }
  function retryPreviews(entry: WrenchEntry): void {
    const again = previewAgain(entry.store);
    again.set(untrack(() => again.get()) + 1);
  }

  /** What the project is made of now, once all of it may run; rejects when it
   *  may not. Only that is then run, whatever changes meanwhile. One question
   *  at a time: whatever else is started until it is answered has that answer. */
  function allowedRunText(entry: WrenchEntry): Promise<RunText> {
    return (entry.asking ??= askForRunText(entry).finally(() => {
      entry.asking = null;
    }));
  }

  async function askForRunText(entry: WrenchEntry): Promise<RunText> {
    void flushSave(entry);
    const known = knownIn(entry);
    const made = await runTextOf(entry);
    await askToRun(made, known, (path, text) =>
      checkMayStart({
        ...partOf(entry, path, text),
        kind: path === null ? "app" : "library",
        name:
          path === null
            ? projectTitle(made.project, entry.path)
            : path.slice(path.lastIndexOf("/") + 1).replace(/\.wrench$/i, ""),
        path: path ?? entry.path,
        ...(path === null ? { changedBy: entry.scripts } : {}),
        parent: entry.win,
      }),
    );
    agreeTo(entry, made, entry.store.serialize());
    retryPreviews(entry);
    return made;
  }

  /** Says why something the user chose did not start, unless they just said
   *  so themselves. */
  async function sayNotStarted(entry: WrenchEntry, error: unknown): Promise<void> {
    if (error instanceof YoreError && error.code === "CANCELLED") return;
    await alertDialog(error instanceof Error ? error.message : String(error), {
      title: "Wrench",
      parent: entry.win,
    });
  }

  /** Start (F5), as the user chooses it. */
  function run(
    entry: WrenchEntry,
    breakAtFirstLine = false,
    target?: Pick<AppEntry, "kind" | "startup">,
  ): void {
    void start(entry, breakAtFirstLine, target).catch((error: unknown) =>
      sayNotStarted(entry, error),
    );
  }

  /** Starts the project, asking first about what in it is not the user's. One
   *  run per designer window: a second Start raises its windows. */
  function start(
    entry: WrenchEntry,
    breakAtFirstLine = false,
    target?: Pick<AppEntry, "kind" | "startup">,
  ): Promise<void> {
    if (entry.run) {
      for (const running of entry.run.windows()) showWindowGroup(running);
      return Promise.resolve();
    }
    if (refuseSession(entry, "run")) return Promise.resolve();
    const chosen = target ?? defaultRunTarget(entry.store.snapshot());
    if (!chosen || entry.runState.get() === "starting") return Promise.resolve();
    return allowedRunText(entry).then((made) => {
      // Started by another Start, closed, or a test is debugged, since.
      if (entry.run || entry.runState.get() === "starting") return;
      if (!liveWindows().includes(entry.win) || refuseSession(entry, "run")) return;
      startAllowed(entry, made, breakAtFirstLine, chosen);
    });
  }

  function startAllowed(
    entry: WrenchEntry,
    made: RunText,
    breakAtFirstLine: boolean,
    target: Pick<AppEntry, "kind" | "startup">,
  ): void {
    if (target.kind !== "terminal") {
      startIdeRun(entry, made, target, breakAtFirstLine);
      return;
    }
    entry.runState.set("starting");
    void (async () => {
      const terminal = (await loadAppModule("terminal")) as {
        openWith?: (options: {
          command: {
            title: string;
            run: (context: {
              stdin: { read(): Promise<Uint8Array | null> };
              stdout: { write(bytes: Uint8Array): void };
              stderr: { write(bytes: Uint8Array): void };
              signal: AbortSignal;
            }) => Promise<number>;
          };
        }) => Promise<unknown>;
      };
      await terminal.openWith?.({
        command: {
          title: projectTitle(made.project, entry.path),
          run: async (context) => {
            let status = 0;
            const handle = startIdeRun(entry, made, target, breakAtFirstLine, {
              ...terminalIO([], context.stdin, context.stdout),
              stdout: context.stdout,
              stderr: context.stderr,
              onError: () => {
                status = 1;
              },
            });
            const stop = () => {
              handle.end();
            };
            context.signal.addEventListener("abort", stop, { once: true });
            if (context.signal.aborted) stop();
            try {
              await handle.ended;
            } finally {
              context.signal.removeEventListener("abort", stop);
            }
            return context.signal.aborted ? 130 : status;
          },
        },
      });
    })().catch((error: unknown) => {
      entry.runState.set("idle");
      entry.view.output({
        kind: "error",
        text: `The terminal could not open: ${errorText(error)}`,
      });
    });
  }

  /** Runs what the user was asked about, and only that. */
  function startIdeRun(
    entry: WrenchEntry,
    made: RunText,
    target: Pick<AppEntry, "kind" | "startup">,
    breakAtFirstLine: boolean,
    terminal?: ReturnType<typeof terminalIO> & {
      stdout: { write(bytes: Uint8Array): void };
      stderr: { write(bytes: Uint8Array): void };
      onError(): void;
    },
  ): RunHandle {
    // Output (the run log) and the Immediate window (System.print) share the
    // bottom group; the Immediate window is in front while the program runs,
    // and an error brings Output forward.
    entry.view.dock.show("output");
    entry.view.dock.show("immediate");
    entry.view.clearOutput();
    const token = entry.diagnostics.beginRun();
    entry.store.running.set(true);
    const { project } = made;
    const snapshot = { ...project, project: { ...project.project, startup: target.startup } };
    const runKind = target.kind;
    entry.allowedCode = projectCode(snapshot);
    entry.appliedCode.set(entry.allowedCode);
    entry.restartNoted = null;
    let handle: RunHandle | null = null;
    // A peer's window runs the host's project: that text is asked about, and
    // not a name that anybody can give it.
    const running = {
      text: made.text,
      libraries: entry.libraries,
      imported: Object.values(made.imported),
    };
    const source = { ...running, own: wasWrittenHere(running), edited: !entry.isPeer };
    const folder = entry.path.slice(0, entry.path.lastIndexOf("/")) || "/";
    const title = projectTitle(snapshot, entry.path);
    // The run's marks are lines of this snapshot's files.
    const units = projectSource(snapshot).units;
    entry.units = units;
    handle = startRun(
      snapshot,
      {
        output: (line) => {
          entry.view.output(line);
          if (line.kind === "error") {
            entry.view.dock.show("output").activatePanel("output");
            terminal?.onError();
            terminal?.stderr.write(new TextEncoder().encode(`${line.text}\n`));
          }
        },
        print: (line) => {
          entry.view.print(line);
          terminal?.write(`${line.text}\n`);
        },
        settled: () => {
          refreshWatches(entry);
        },
        paused: (stop) => {
          entry.pause.set(stop);
          if (stop) refreshWatches(entry);
        },
        state: (state) => {
          entry.runState.set(state);
          if (state !== "ended") return;
          entry.pause.set(null);
          entry.store.running.set(false);
          if (entry.run !== handle) return;
          entry.run = null;
          entry.appliedCode.set(null);
          if (entry.applyTimer) clearTimeout(entry.applyTimer);
          entry.applyTimer = null;
        },
        // Marks belong to the text the program runs: the Run's own revision,
        // or — after Edit and Continue — the current text once it is all
        // applied.
        diagnostics: (list) => {
          const current = handle !== null && runsCurrentCode(entry, handle.appliedCode());
          entry.diagnostics.finishRun(
            current ? entry.diagnostics.revision() : token,
            combinedMarks(current ? entry.units : units, list),
          );
        },
        showCode: (unit, line) => {
          entry.view.showCode(unit, line);
        },
        bindingPushed: (formId, controlId, key) => {
          entry.view.bindingPushed(formId, controlId, key);
        },
        bindingFailed: (formId, label) => {
          entry.view.bindingFailed(formId, label);
        },
        code: (unit) => entry.allowedCode.get(unit) ?? "",
        projectName: () => projectTitle(entry.store.snapshot(), entry.path),
      },
      {
        app: "wrench",
        mode: "ide",
        title,
        path: folder,
        source,
        file: entry.path,
        readLibrary: (path) => Promise.resolve(made.files[path] ?? null),
        placeKey: entry.id,
        page: settings.get().page,
        editAndContinue,
        ...(terminal ? { terminal } : {}),
        ...(breakAtFirstLine ? { breakAtFirstLine: true } : {}),
        ...(runKind === "wallpaper" || runKind === "saver"
          ? {
              desktop: {
                kind: runKind,
              },
            }
          : {}),
      },
    );
    retirement.own(handle.ended);
    // A run that ended before startRun returned (no class to run) is over.
    if (handle.state() !== "ended") {
      entry.run = handle;
      handle.debug.setBreakpoints(entry.breakpoints.lines.get());
    }
    return handle;
  }

  /** Watches: re-read every expression in the running program. One pass at
   *  a time; a pass requested while one runs is folded into the next. */
  const watching = new WeakMap<WrenchEntry, "busy" | "again">();
  function refreshWatches(entry: WrenchEntry): void {
    const tests = testDebug(entry);
    if (tests) return void refreshTestWatches(entry, tests);
    const run = entry.run;
    const exprs = entry.view.watchExpressions();
    if (!run || !exprs.length) return;
    if (watching.has(entry)) {
      watching.set(entry, "again");
      return;
    }
    watching.set(entry, "busy");
    void run.watch(exprs, entry.view.selectedFrame()).then((values) => {
      if (entry.run === run) entry.view.setWatchValues(values);
      const again = watching.get(entry) === "again";
      watching.delete(entry);
      if (again) refreshWatches(entry);
    });
  }

  /** Watches while a test is stopped under Debug Test: each expression in
   *  the selected frame. */
  async function refreshTestWatches(entry: WrenchEntry, tests: TestRunDebug): Promise<void> {
    const exprs = entry.view.watchExpressions();
    if (!exprs.length || !tests.paused()) return;
    const frame = entry.view.selectedFrame();
    const values: WatchValue[] = [];
    for (const expr of exprs) {
      const r = await tests.evaluate(expr, frame).catch(() => null);
      values.push(
        !r
          ? { value: "", type: null }
          : r.ok
            ? { value: r.value.value, type: r.value.type }
            : { value: `<${r.message}>`, type: null },
      );
    }
    if (testDebug(entry) === tests) entry.view.setWatchValues(values);
  }

  // ── Edit and Continue ──────────────────────────────────────────────────
  /** A code edit while running: apply once typing pauses. */
  function scheduleApply(entry: WrenchEntry): void {
    if (entry.applyTimer) clearTimeout(entry.applyTimer);
    entry.applyTimer = setTimeout(() => {
      entry.applyTimer = null;
      void applyCode(entry, false);
    }, APPLY_DELAY_MS);
  }

  /** The windows whose Apply Code Changes waits for the user's answer. */
  const applyWaits = new WeakSet<WrenchEntry>();

  /** Apply the editor's code to the running program. `explicit` is the
   *  Apply Code Changes button: it reports a compile error in Output and asks
   *  about a restart. A typing pause applies silently when it can, leaves
   *  compile errors to the live marks, and notes a needed restart once. */
  async function applyCode(entry: WrenchEntry, explicit: boolean): Promise<void> {
    if (entry.applyTimer) clearTimeout(entry.applyTimer);
    entry.applyTimer = null;
    const run = entry.run;
    if (!run) return;
    if (entry.unasked) {
      // What somebody else put in waits for the user, and Apply asks about it.
      // Another Apply is the same one; a start or tests that ask answer it too.
      if (!explicit || applyWaits.has(entry)) return;
      applyWaits.add(entry);
      try {
        let asked: string;
        do asked = (await allowedRunText(entry)).text;
        while (entry.run === run && entry.store.serialize() !== asked);
      } catch (error) {
        await sayNotStarted(entry, error);
        return;
      } finally {
        applyWaits.delete(entry);
      }
      if (entry.run !== run) return;
      entry.unasked = false;
    }
    takeCode(entry, projectCode(entry.store.snapshot()));
    await applyAllowed(entry, run, explicit);
  }

  async function applyAllowed(
    entry: WrenchEntry,
    run: RunHandle,
    explicit: boolean,
  ): Promise<void> {
    const result = await run.applyCode();
    if (entry.run !== run) return;
    entry.appliedCode.set(run.appliedCode());
    // The button's answer is in Output, which the Immediate window covers
    // while the program runs; a typing pause leaves the panels alone.
    if (explicit) entry.view.dock.show("output").activatePanel("output");
    switch (result.status) {
      case "applied":
        entry.restartNoted = null;
        return;
      case "compile-error": {
        const { unit, line, message } = result;
        if (line !== null)
          entry.diagnostics.finishRun(
            entry.diagnostics.revision(),
            combinedMarks(entry.units, [{ unit, line, message }]),
          );
        if (!explicit) return;
        const name = entry.store.storeOf(unit)?.formName.get() ?? "";
        entry.view.output({
          kind: "error",
          text: `Compile error${line !== null ? ` (${name}, line ${String(line)})` : ""}: ${message}. The old code keeps running.`,
          ...(line !== null ? { unit, line } : {}),
        });
        if (line !== null) entry.view.showCode(unit, line);
        return;
      }
      case "restart-required": {
        if (!explicit) {
          if (entry.restartNoted === result.reason) return;
          entry.restartNoted = result.reason;
          entry.view.output({
            kind: "info",
            text: `// Not applied: this edit ${result.reason}. Apply Code Changes to restart.`,
          });
          return;
        }
        const choice = await customDialog({
          title: "Edit and Continue",
          body: new Text(`Restart the program? This edit ${result.reason}.`).preWrap().maxW(420),
          okLabel: "Restart",
          cancelLabel: "Keep Editing",
          parent: entry.win,
        }).result();
        if (choice === true && entry.run === run) await restart(entry, selectedRunTarget(entry));
        return;
      }
      default:
        return;
    }
  }

  async function restart(entry: WrenchEntry, target?: AppEntry): Promise<void> {
    const current = entry.run;
    if (current) {
      current.end();
      await current.ended;
    }
    run(entry, false, target);
  }

  // ── Save ───────────────────────────────────────────────────────────────
  function scheduleSave(entry: WrenchEntry): void {
    if (entry.isPeer || !isWritablePath(entry.path)) return;
    if (entry.saveTimer) clearTimeout(entry.saveTimer);
    entry.saveTimer = setTimeout(() => {
      ownSave(entry);
    }, SAVE_DEBOUNCE_MS);
  }

  /** Save Now (Ctrl+S): write what is pending, and keep the project as it is
   *  now as a version — an explicit save is a moment the file's history
   *  always records, however recent the last one (the VFS otherwise keeps
   *  one version per burst of autosaves). */
  async function saveNow(entry: WrenchEntry | undefined): Promise<void> {
    if (!entry) return;
    const saved = flushSave(entry, true);
    // It may be the user's now.
    retryPreviews(entry);
    await saved;
    if (entry.isPeer || !isWritablePath(entry.path)) return;
    try {
      await checkpointById(entry.id);
    } catch (e) {
      console.warn("[wrench] Save Now could not keep a version:", e);
    }
    if (testsOnSave(testsOnSaveMap(), entry.id) && !entry.testRun)
      void runProjectTests(entry, undefined, { onSave: true });
  }

  function ownSave(entry: WrenchEntry | undefined): void {
    const saving = flushSave(entry);
    if (saving) retirement.own(saving);
  }

  function flushSave(entry: WrenchEntry | undefined, byHand = false): Promise<unknown> | undefined {
    if (!entry) return;
    if (entry.saveTimer) {
      clearTimeout(entry.saveTimer);
      entry.saveTimer = null;
    }
    // A peer's window has no file: the host owns (and saves) the project.
    if (entry.isPeer || !isWritablePath(entry.path)) return;
    const body = entry.store.serialize();
    // What was written here runs without a question (script-run.ts).
    const edit = noteSave(entry, body, byHand);
    if (edit)
      void noteScriptEdited(entry.id, edit.from, edit.to, entry.libraries).catch((e: unknown) => {
        console.warn("[wrench] could not note the edit:", e);
      });
    return entry.saves.save(body).catch((e: unknown) => {
      console.error("[wrench] save failed:", e);
    });
  }

  // ── Lifecycle ────────────────────────────────────────────────────────────
  function hide(): void {
    for (const win of liveWindows()) {
      if (isWinVisible(win)) {
        ownSave(entryOf(win));
        hideWindowGroup(win);
      }
    }
  }

  function isVisible(): boolean {
    return liveWindows().some(isWinVisible);
  }

  function openFile(entry: { path?: string } | null | undefined): Promise<void> {
    return entry?.path ? show(entry.path) : Promise.resolve();
  }

  async function onQuit(): Promise<void> {
    let failed = false;
    let primary: unknown;
    try {
      const lastSaves = async () => {
        try {
          await saveForQuit(liveWindows(), wrenchDocumentCfg);
        } finally {
          await shareMod?.stopActive();
        }
      };
      retirement.own(lastSaves());
      for (const win of liveWindows()) {
        const entry = entryOf(win);
        if (!entry) continue;
        entry.run?.end();
        stopTests(entry);
        entry.diagnostics.dispose();
        entry.unfollow?.();
        entry.unlistenEdit?.();
      }
      try {
        beforeCloseUnsub?.();
      } catch {
        /* ignore */
      }
      beforeCloseUnsub = null;
      unbindPageHide?.();
      unbindPageHide = null;
    } catch (error) {
      failed = true;
      primary = error;
    }
    try {
      await retirement.settled();
    } catch (cleanup) {
      if (failed && cleanup !== primary)
        throw new AggregateError(
          [primary, cleanup],
          "Wrench shutdown and resource retirement failed",
        );
      throw cleanup;
    }
    if (failed) throw primary;
  }

  // ── Scripting verbs (manifest `verbs:`) — act on the frontmost window ─────
  function frontEntry(): WrenchEntry {
    const wins = liveWindows().filter((w) => !w.isClosed());
    const front = frontmostAppWindow("wrench");
    const win =
      (front && wins.includes(front) ? front : null) ||
      wins.find((w) => w.isActive()) ||
      itemAt(wins, wins.length - 1);
    if (!win) throw new YoreError("No Wrench window is open", "APP_NOT_RUNNING");
    const entry = entryOf(win);
    if (!entry) throw new YoreError("Wrench window has no application state", "APP_NOT_RUNNING");
    return entry;
  }

  async function newProject(): Promise<string> {
    bindLifecycleListeners();
    const { createDraft } = await import("../../sdk/system/documents.ts");
    const target = await createDraft(wrenchDocumentCfg);
    await show(target);
    return target;
  }

  function content(): string {
    return frontEntry().store.serialize();
  }

  async function save(): Promise<void> {
    await flushSave(frontEntry());
  }

  // ── The add-in verbs (F12.3; the edits are verbs.ts, over the store) ──
  async function openPath(args: { path: string }): Promise<string> {
    if (!(await vfsStat(args.path).catch(() => null)))
      throw new YoreError(`There is no project at ${args.path}.`, "BAD_ARGS");
    if (!(await openProject(args.path)))
      throw new YoreError(`Wrench could not open ${args.path}.`, "BAD_ARGS");
    return args.path;
  }
  /** `edit` on the front project, by `script`: what the user typed is saved as
   *  theirs first, and what follows is not until they save. */
  function scripted<T>(script: string, edit: (project: ProjectStore) => T): T {
    const entry = frontEntry();
    void flushSave(entry);
    return editByScript(
      entry,
      script,
      () => entry.store.serialize(),
      () => edit(entry.store),
    );
  }
  function addControl(args: { type: string; name?: string; form?: string }, by = ""): string {
    return scripted(by, (project) => verbs.addControl(project, args));
  }
  function setProperty(
    args: {
      object?: string;
      property: string;
      value: unknown;
      form?: string;
    },
    by = "",
  ): void {
    scripted(by, (project) => {
      verbs.setProperty(project, args);
    });
  }
  function insertCode(args: { code: string; into?: string; line?: number }, by = ""): number {
    return scripted(by, (project) => verbs.insertCode(project, args));
  }
  async function startProject(): Promise<void> {
    const entry = frontEntry();
    await start(entry, false, selectedRunTarget(entry));
  }
  function endProject(): void {
    endSession(frontEntry());
  }

  return {
    show,
    hide,
    isVisible,
    openFile,
    openUrl,
    onQuit,
    newProject,
    content,
    save,
    openPath,
    addControl,
    setProperty,
    insertCode,
    startProject,
    endProject,
  };
}
