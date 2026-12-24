// A made app (F10): a Wrench project that Make App turned into a droplet,
// launched straight into run mode with no IDE. The droplet registry
// (sdk/wren/droplets.ts) registers each `.wrench` file in the Droplets
// folder with this module; a shipped app can use it the same way.
//
// Lifecycle mapping (registry ↔ run):
//   show()        load the project, start one run in "app" mode under the
//                 app's own id (its windows, taskbar group, timers and process
//                 record). A second show() while running raises its forms.
//   run ends      (the last form unloaded and the last window code built
//                 closed, Program.end(), End on an error)
//                 → quitApp(id). A run that could not start (a compile error)
//                 says why first; a made app has no Output window.
//   hide()        hide every form window; isVisible() is "any form showing".
//   openFile()    the made app's own file (or its /Apps entry) double-clicked
//                 is a launch — show(). Any other file (a type it opens, a
//                 file dropped on it) starts it if needed, then reaches the
//                 program's Program.onOpen.
//   openUrl()     a URL for its scheme: starts it if needed, then
//                 Program.onUrl.
//   relaunch      show() while running shows its forms again (a form closed
//                 to the tray too) — or, with Launch set to "New window", a
//                 new copy of its startup form — then Program.onLaunch.
//   callVerb()    a verb another program told it (Apps.tell): starts it if
//                 needed, then the program's Verbs.<verb>(args), in its queue.
//   runFileAction()  a file action it declares (`fileActions`), chosen in a
//                 file's right-click menu: starts it if needed, then the
//                 program's Program.onFileAction. One marked `background`
//                 starts it without its startup object (RunInfo.background):
//                 no form or Open dialog shows, and the app quits when the
//                 handler is done. A launch meanwhile (show, a file, a URL, a
//                 verb) runs the startup object of that same run.
//   onQuit()      end the run (killApp, the registry's last-window sweep).
//
// Intents that come before the program listens (the file that launched it,
// before the form's Load subscribed) wait in its Program until it does.
//
// A made app never carries the debugger: mode "app" creates its VM without
// one, so no interpret can install the line hook (runtime.ts, runDebugs).
// System.print has nowhere to go and is dropped.

import { promiseFrom } from "../../std/promise.ts";
import type { Window } from "../../gui/toolkit.ts";
import { startRun, type RunCallbacks, type RunHandle, type RunInfo } from "./runtime.ts";
import { DEFAULT_APP_SPEC, parseProject, type AppSpec, type ProjectDoc } from "./project-model.ts";
import type { ProgramIntent, ProgramSource } from "../../system/program/internal/program.ts";
import { snapshotLibraries, textRecord } from "./libraries.ts";
import { resolveLibraryPath } from "../module-names.ts";
import { isWritablePath, pathFor, readById, readText, stat } from "../../system/files.ts";
import { dropletStem } from "../../system/scripting/internal/droplet-manifest.ts";
import { isLaunchCancellation } from "../../system/apps/internal/launch-failure.ts";
import type { FileProgram } from "../../system/scripting/internal/script-run.ts";
import { getProc, maybeQuit, quitApp } from "../../system/apps.ts";
import { hideWindowGroup } from "../../system/windows.ts";
import { alertDialog } from "../../system/dialog.ts";
import { terminalIO } from "./terminal-io.ts";
import type { DesktopLayerKind } from "../../system/wallpaper/internal/desktop-layer.ts";

/** Asks whether a program read from a file may start (script-run.ts
 *  `checkMayStart`), and rejects when it may not. The desktop passes it in: a
 *  packaged app carries its project and never asks. */
export type AdmitProgram = (program: FileProgram) => Promise<void>;

export interface MadeAppProgram {
  readonly project: ProjectDoc;
  /** Program.title and the title of its dialogs. */
  readonly title: string;
  /** Program.path: the folder the made app lives in. */
  readonly path: string;
  /** The project's file when it was made: relative imports resolve here. */
  readonly file?: string;
  /** The libraries it was made with, by absolute path. */
  readonly libraries?: Readonly<Record<string, string>>;
  /** It ships with the desktop (a bundled `.wap`): trusted (RunInfo.shipped). */
  readonly shipped?: boolean;
  /** The text the question was about, with its libraries (RunInfo.source). */
  readonly source?: ProgramSource;
  /** It is an app of its own, with its project in it (RunInfo.packaged). */
  readonly packaged?: boolean;
}

/** What the host needs from the system; the droplet registry passes the real
 *  ones, tests pass fakes. */
export interface MadeAppDeps {
  startRun(project: ProjectDoc, cb: RunCallbacks, info: RunInfo): RunHandle;
  load(): Promise<MadeAppProgram>;
  /** quitApp(id): the registry's quit, which calls onQuit. */
  quit(): void;
  /** Whether an opened entry is the made app itself (its own file or its
   *  registry entry): a launch, not a document. */
  isSelf(entry: { id?: unknown; appId?: unknown }): boolean;
  hideWindow(win: Window): void;
  isShowing(win: Window): boolean;
  alert(message: string, title: string): Promise<void>;
}

export interface MadeAppInstance {
  show(): Promise<void>;
  hide(): void;
  isVisible(): boolean;
  openFile(entry: unknown): Promise<void>;
  openUrl(url: string | URL, parsed?: unknown): Promise<void>;
  /** `Apps.tell(app, verb, args)`: starts the app if it is not running,
   *  then runs its `Verbs.<verb>(args)` and answers what it returned. */
  callVerb(verb: string, args: unknown): Promise<unknown>;
  /** A file action it declares (`fileActions`) chosen on a file: starts the
   *  app if needed, then the program's Program.onFileAction. */
  runFileAction(action: string, ctx: { entry?: unknown }): Promise<void>;
  onQuit(): Promise<void>;
}

function codeOf(project: ProjectDoc, unit: string): string {
  return (
    project.forms.find((f) => f.id === unit)?.doc.code ??
    project.modules.find((m) => m.id === unit)?.code ??
    ""
  );
}

/** What a made app or a made visual does around its one run. */
interface MadeRunHooks {
  /** Whether the instance still wants the run (it has not quit or stopped). */
  wanted(): boolean;
  /** Its run is over, or never began: forget it. */
  ended(): void;
  /** After an error is shown: whether the app should quit now (a made app
   *  quitting meanwhile already is). */
  quitAfterError(): boolean;
  /** The program, once loaded. */
  loaded?(program: MadeAppProgram): void;
  /** Its run, as soon as it has one (before any of its callbacks can end it). */
  running(run: RunHandle): void;
  /** Whether this run holds its startup object back (RunInfo.background). */
  background?(): boolean;
  /** A made visual's layer. */
  readonly desktop?: { readonly kind: DesktopLayerKind };
}

/** Load the made program and start its run. A program that cannot load,
 *  or a run that ends without having started (a compile error, no startup
 *  object), says why before the app quits, so it never vanishes without a
 *  word. */
async function startMadeRun(id: string, deps: MadeAppDeps, hooks: MadeRunHooks): Promise<void> {
  let program: MadeAppProgram;
  try {
    program = await deps.load();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    hooks.ended();
    // The user said it may not run: nothing to tell them.
    if (!isLaunchCancellation(error))
      await deps.alert(`The app could not be opened: ${message}`, id);
    if (hooks.quitAfterError()) deps.quit();
    return;
  }
  if (!hooks.wanted()) return;
  hooks.loaded?.(program);
  const errors: string[] = [];
  /** The error that ended a started run without a sheet (`RunOutput.stopped`). */
  let stopped: string | null = null;
  let started = false;
  let over = false;
  const isOver = (): boolean => over;
  const run = deps.startRun(
    program.project,
    {
      output: (entry) => {
        if (entry.kind !== "error") return;
        errors.push(entry.text);
        if (entry.stopped) stopped ??= entry.text;
      },
      print: () => {},
      state: (state) => {
        if (state === "running") started = true;
        if (state !== "ended" || isOver()) return;
        over = true;
        if (!hooks.wanted()) {
          hooks.ended();
          return;
        }
        hooks.ended();
        const why = started ? stopped : errors[0];
        void (why ? deps.alert(why, program.title) : Promise.resolve()).then(() => {
          if (hooks.quitAfterError()) deps.quit();
        });
      },
      diagnostics: () => {},
      showCode: () => {},
      code: (unit) => codeOf(program.project, unit),
      projectName: () => program.title,
    },
    {
      app: id,
      mode: "app",
      title: program.title,
      ...(program.shipped ? { shipped: true } : {}),
      ...(program.source ? { source: program.source } : {}),
      ...(program.packaged ? { packaged: true } : {}),
      path: program.path,
      placeKey: id,
      ...(program.file ? { file: program.file } : {}),
      // Only the libraries it was made with: a made app is a build.
      readLibrary: (path) => promiseFrom(() => program.libraries?.[path] ?? null),
      ...(hooks.background?.() ? { background: true } : {}),
      // A made visual: Escape leaves through the registry, which stops it.
      ...(hooks.desktop ? { desktop: hooks.desktop } : {}),
    },
  );
  // A run that ended before startRun returned is already over.
  if (!isOver()) hooks.running(run);
}

export function madeAppInstance(id: string, deps: MadeAppDeps): MadeAppInstance {
  let handle: RunHandle | null = null;
  /** What the program running declares (Project Properties). */
  let app: AppSpec = DEFAULT_APP_SPEC;
  let starting: Promise<void> | null = null;
  let quitting = false;

  const inBackground = (action: string) =>
    app.fileActions.some((a) => a.id === action && a.background === true);

  /** `action`: the file action it is started for, if it is. */
  async function start(action?: string): Promise<void> {
    await startMadeRun(id, deps, {
      wanted: () => !quitting,
      background: () => action !== undefined && inBackground(action),
      ended: () => void (handle = null),
      quitAfterError: () => !quitting,
      loaded: (program) => void (app = program.project.project.app),
      running: (run) => void (handle = run),
    });
  }

  async function ensureStarted(action?: string): Promise<RunHandle | null> {
    if (!handle) await (starting ??= start(action).finally(() => (starting = null)));
    return handle;
  }

  /** Hand `run` a launch. One started in the background for a file action
   *  runs its startup object now, the intent already waiting for it. */
  function launchWith(run: RunHandle | null, intent: ProgramIntent): void {
    run?.deliver(intent);
    run?.begin();
  }

  async function show(): Promise<void> {
    if (handle) {
      if (handle.begin()) return;
      if (app.launch === "new-window") handle.newWindow();
      else handle.raise();
      handle.deliver({ kind: "launch" });
      return;
    }
    (await ensureStarted())?.begin();
  }

  async function openFile(entry: unknown): Promise<void> {
    const e = (entry ?? {}) as { id?: unknown; appId?: unknown; path?: unknown };
    if (deps.isSelf(e) || typeof e.path !== "string" || !e.path) return show();
    const paths = [e.path];
    launchWith(await ensureStarted(), { kind: "open", paths });
  }

  async function openUrl(url: string | URL, parsed?: unknown): Promise<void> {
    const raw = String(url);
    const p = (parsed ?? {}) as { scheme?: unknown; rest?: unknown };
    const colon = raw.indexOf(":");
    const scheme = typeof p.scheme === "string" ? p.scheme : raw.slice(0, Math.max(0, colon));
    const rest = typeof p.rest === "string" ? p.rest : raw.slice(colon + 1);
    launchWith(await ensureStarted(), {
      kind: "url",
      url: raw,
      scheme: scheme.toLowerCase(),
      rest,
    });
  }

  async function runFileAction(action: string, ctx: { entry?: unknown }): Promise<void> {
    const entry = (ctx.entry ?? {}) as { path?: unknown };
    if (typeof entry.path !== "string" || !entry.path) return;
    const path = entry.path;
    const run = await ensureStarted(action);
    if (!run) return;
    const intent: ProgramIntent = { kind: "action", action, path };
    // An action that runs in the background leaves the startup object held;
    // any other launches the app, a run held for an earlier action included.
    if (inBackground(action)) run.deliver(intent);
    else launchWith(run, intent);
  }

  async function callVerb(verb: string, args: unknown): Promise<unknown> {
    const run = await ensureStarted();
    if (!run) throw new Error("The app could not start.");
    run.begin();
    return run.callVerb(verb, args);
  }

  return {
    show,
    callVerb,
    runFileAction,
    hide() {
      for (const win of handle?.windows() ?? []) deps.hideWindow(win);
    },
    isVisible() {
      return (handle?.windows() ?? []).some((win) => deps.isShowing(win));
    },
    openFile,
    openUrl,
    onQuit() {
      quitting = true;
      const run = handle;
      handle = null;
      run?.end();
      return run?.ended ?? Promise.resolve();
    },
  };
}

/** A made wallpaper or screensaver: a desktop visual the
 *  registry starts and stops. Its first form shown is put full-desktop as
 *  that kind's layer (runtime.ts `RunInfo.desktop`).
 *
 *   start()     load the project and start one run (nothing if one runs).
 *   stop()      end the run (the registry's stop: another visual started,
 *               the wallpaper switched, the saver dismissed).
 *   isActive()  true from start() until the run ends or stops — at once,
 *               not when the project has loaded, so a second start() and
 *               the wallpaper picker's poll see it.
 *   run ends    (Program.end(), the last form unloaded)
 *               → quitApp(id), which stops it.
 */
export interface MadeVisualInstance {
  start(): void;
  stop(): Promise<void> | undefined;
  isActive(): boolean;
}

export function madeVisualInstance(
  id: string,
  kind: DesktopLayerKind,
  deps: MadeAppDeps,
): MadeVisualInstance {
  let active = false;
  let handle: RunHandle | null = null;

  async function start(): Promise<void> {
    await startMadeRun(id, deps, {
      wanted: () => active,
      ended: () => {
        handle = null;
        active = false;
      },
      quitAfterError: () => true,
      running: (run) => void (handle = run),
      desktop: { kind },
    });
  }

  return {
    start() {
      if (active) return;
      active = true;
      void start();
    },
    stop() {
      if (!active && !handle) return;
      active = false;
      const run = handle;
      handle = null;
      run?.end();
      return run?.ended ?? Promise.resolve();
    },
    isActive: () => active,
  };
}

/** The system behind MadeAppDeps, for a made app or a made visual. */
function systemDeps(
  id: string,
  load: () => Promise<MadeAppProgram>,
  isSelf: (entry: { id?: unknown; appId?: unknown }) => boolean,
): MadeAppDeps {
  return {
    startRun,
    load,
    quit: () => void quitApp(id),
    isSelf,
    hideWindow: (win) => {
      hideWindowGroup(win, { skipDirtyCheck: true });
    },
    isShowing: (win) => win.isShowing() && !win.isMinimized() && !win.isClosed(),
    // The run it speaks for is over, so nothing else keeps the app: without
    // this a program of its own ends before the message is up.
    alert: async (message, title) => {
      const release = getProc(id).keepAlive();
      try {
        await alertDialog(message, { title });
      } finally {
        release();
      }
    },
  };
}

/** The registry module for a made app: the real system behind MadeAppDeps. */
export function madeAppModule(
  id: string,
  load: () => Promise<MadeAppProgram>,
  isSelf: (entry: { id?: unknown; appId?: unknown }) => boolean = (e) => e.appId === id,
) {
  return {
    create(): MadeAppInstance {
      return madeAppInstance(id, systemDeps(id, load, isSelf));
    },
  };
}

/** A made app whose project is a file (the Droplets folder's `.wrench`),
 *  read fresh at each launch so a re-made app runs its new build. */
export function madeAppFileModule(id: string, inode: string, admit: AdmitProgram) {
  return madeAppModule(
    id,
    fileProgram(inode, admit),
    (entry) => entry.appId === id || entry.id === inode,
  );
}

/** A terminal project runs as a command when `open` is called from a shell.
 * Desktop launch opens a Terminal tab attached directly to the command. */
export function madeTerminalFileModule(id: string, inode: string, admit: AdmitProgram) {
  const load = fileProgram(inode, admit);
  const encoder = new TextEncoder();
  return {
    create() {
      const runs = new Set<RunHandle>();
      return {
        async show() {
          const terminal = (await import("../../system/apps.ts").then((apps) =>
            apps.loadAppModule("terminal"),
          )) as {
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
              title: id.slice("droplet:".length),
              run: (context) => this.runInTerminal(context, []),
            },
          });
        },
        hide() {},
        isVisible: () => false,
        onQuit() {
          const retiring = [...runs];
          for (const run of retiring) run.end();
          runs.clear();
          return Promise.all(retiring.map((run) => run.ended)).then(() => {});
        },
        async openFile() {
          await this.show();
        },
        async runInTerminal(
          context: {
            stdin?: { read(): Promise<Uint8Array | null> };
            stdout: { write(bytes: Uint8Array): void };
            stderr: { write(bytes: Uint8Array): void };
            signal?: AbortSignal;
          },
          args: string[],
        ): Promise<number> {
          const program = await load().catch((error: unknown) => {
            if (!runs.size)
              queueMicrotask(() => {
                maybeQuit(id);
              });
            throw error;
          });
          if (program.project.project.app.kind !== "terminal")
            throw new Error("This is not a terminal app.");
          const io = terminalIO(args, context.stdin, context.stdout);
          let status = 0;
          const write = (sink: typeof context.stdout, line: string) => {
            sink.write(encoder.encode(line));
          };
          const run = startRun(
            program.project,
            {
              output(entry) {
                if (entry.kind === "error") {
                  status = 1;
                  write(context.stderr, `${entry.text}\n`);
                }
              },
              print(entry) {
                write(context.stdout, `${entry.text}\n`);
              },
              state() {},
              diagnostics() {},
              showCode() {},
              code: (unit) => codeOf(program.project, unit),
              projectName: () => program.title,
            },
            {
              app: id,
              mode: "app",
              title: program.title,
              path: program.path,
              placeKey: id,
              ...(program.source ? { source: program.source } : {}),
              terminal: io,
              ...(program.file ? { file: program.file } : {}),
              readLibrary: (path) => promiseFrom(() => program.libraries?.[path] ?? null),
            },
          );
          runs.add(run);
          const stop = () => {
            run.end();
          };
          context.signal?.addEventListener("abort", stop, { once: true });
          if (context.signal?.aborted) stop();
          try {
            await run.ended;
          } finally {
            context.signal?.removeEventListener("abort", stop);
            runs.delete(run);
            if (!runs.size)
              queueMicrotask(() => {
                maybeQuit(id);
              });
          }
          return context.signal?.aborted ? 130 : status;
        },
      };
    },
  };
}

/** A made visual whose project is a file (G5): see madeAppFileModule. */
export function madeVisualFileModule(
  id: string,
  kind: DesktopLayerKind,
  inode: string,
  admit: AdmitProgram,
) {
  const isSelf = (entry: { id?: unknown; appId?: unknown }) =>
    entry.appId === id || entry.id === inode;
  return {
    create: (): MadeVisualInstance =>
      madeVisualInstance(id, kind, systemDeps(id, fileProgram(inode, admit), isSelf)),
  };
}

/** A project carried with its app (a packaged app's resources), not read
 *  from a file: its text, and the Wrench libraries it imports. */
export interface CarriedProject {
  readonly text: () => Promise<string>;
  /** Each library's text by the name the imports give it (`@libraries/Card
   *  Table.wrench`, or an absolute path under no import root): a rooted
   *  name resolves under this realm's roots, wherever the build had them. */
  readonly libraries: Readonly<Record<string, string>>;
}

/** Load an installed project's current revision for a new app run. One the
 *  desktop does not ship is the user's file, so `admit` is asked; a packaged
 *  app's (`carried`) is the package. */
export function installedAppProgram(
  file: string,
  title: string,
  path: string,
  entry?: string,
  carried?: CarriedProject,
  shipped = false,
  admit?: AdmitProgram,
): () => Promise<MadeAppProgram> {
  return async () => {
    // A carried project has no file record, and so no saved source path;
    // its libraries came with it (none is read from this machine's files).
    const text = carried ? await carried.text() : await readText(file);
    let project = parseProject(text);
    if (carried) {
      const entries = project.project.app.entries;
      if (entries.length) {
        const own = entries.find((item) => item.id === entry);
        if (!own) throw new Error(`it has no entry "${String(entry)}".`);
        project = { ...project, project: { ...project.project, startup: own.startup } };
      }
      // A package never asks; a file that a program of its own runs does.
      if (admit) {
        const { libraries } = carried;
        const name = file.slice(file.lastIndexOf("/") + 1).replace(/\.wap$/i, "");
        await admit({ kind: "app", name, path: file, text, libraries });
      }
      return {
        project,
        title,
        path,
        // What was asked about is asked about for the network too.
        ...(admit ? { source: { text, libraries: carried.libraries } } : { packaged: true }),
        // The run resolves the program's imports with no file of its own.
        libraries: Object.fromEntries(
          Object.entries(carried.libraries).map(([name, text]) => [
            resolveLibraryPath("", name),
            text,
          ]),
        ),
        // Nothing it runs is read from a file, its libraries included.
        ...(shipped ? { shipped: true } : {}),
      };
    }
    const record = await stat(file);
    const entries = project.project.app.entries;
    if (entries.length) {
      const own = entries.find((item) => item.id === entry);
      if (!own) throw new Error(`it has no entry "${String(entry)}".`);
      project = { ...project, project: { ...project.project, startup: own.startup } };
    }
    const sourcePath = typeof record?.sourcePath === "string" ? record.sourcePath : null;
    const savedLibraries = sourcePath ? textRecord(record?.libraries) : null;
    const libraries = savedLibraries
      ? { texts: savedLibraries, problems: [] }
      : await snapshotLibraries(project, file, async (libraryPath) =>
          readText(libraryPath).catch(() => null),
        );
    if (libraries.problems.length)
      throw new Error(
        `libraries: ${libraries.problems.map((problem) => problem.message).join("; ")}`,
      );
    // Trusted only when everything it runs ships too: a library read from
    // a writable folder (the user's @libraries) is the user's code.
    const trusted = shipped && Object.keys(libraries.texts).every((p) => !isWritablePath(p));
    if (!trusted) {
      if (!admit) throw new Error("nothing here can ask whether it may run.");
      const name = file.slice(file.lastIndexOf("/") + 1).replace(/\.wap$/i, "");
      await admit({ kind: "app", name, path: file, text, libraries: libraries.texts });
    }
    return {
      project,
      title,
      path,
      ...(sourcePath ? { file: sourcePath } : {}),
      libraries: libraries.texts,
      ...(trusted ? { shipped: true } : { source: { text, libraries: libraries.texts } }),
    };
  };
}

/** The registry module of an installed project: an app in windows, or a
 *  desktop visual for a wallpaper or screensaver. */
export function installedAppModule(
  id: string,
  kind: "app" | DesktopLayerKind,
  load: () => Promise<MadeAppProgram>,
) {
  const isSelf = (entry: { id?: unknown; appId?: unknown }) => entry.appId === id;
  if (kind === "app") return madeAppModule(id, load, isSelf);
  return {
    create: (): MadeVisualInstance => madeVisualInstance(id, kind, systemDeps(id, load, isSelf)),
  };
}

/** Reads a made app's project from its file, fresh at each launch, and asks
 *  `admit` before it gives it. */
export function fileProgram(inode: string, admit: AdmitProgram): () => Promise<MadeAppProgram> {
  return async () => {
    const path = (await pathFor(inode)) ?? "";
    const rec = (await readById(inode)) as {
      body?: unknown;
      sourcePath?: unknown;
      libraries?: unknown;
    } | null;
    if (!rec) throw new Error("its file is gone.");
    const text = typeof rec.body === "string" ? rec.body : "";
    const project = parseProject(text);
    const file = path.slice(path.lastIndexOf("/") + 1);
    const libraries = textRecord(rec.libraries);
    // Its file's name, not the one it gives itself.
    await admit({ kind: "app", name: dropletStem(file), path, text, libraries });
    return {
      project,
      title: project.project.name || dropletStem(file),
      path: path.slice(0, path.lastIndexOf("/")) || "/",
      ...(typeof rec.sourcePath === "string" && rec.sourcePath ? { file: rec.sourcePath } : {}),
      libraries,
      source: { text, libraries },
    };
  };
}
