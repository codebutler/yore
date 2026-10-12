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
//   onQuit()      end the run (killApp, the registry's last-window sweep).
//
// Intents that come before the program listens (the file that launched it,
// before the form's Load subscribed) wait in its Program until it does.
//
// A made app never carries the debugger: mode "app" creates its VM without
// one, so no interpret can install the line hook (runtime.ts, runDebugs).
// System.print has nowhere to go and is dropped.

import type { Window } from "../../gui/toolkit.ts";
import { startRun, type RunCallbacks, type RunHandle, type RunInfo } from "./runtime.ts";
import { parseProject, type ProjectDoc } from "./project-model.ts";
import { pathFor, readById } from "../../system/files.ts";
import { dropletStem } from "../../system/scripting/internal/droplet-manifest.ts";
import { quitApp, maybeQuit } from "../../system/apps.ts";
import { hideWindowGroup } from "../../system/windows.ts";
import { alertDialog } from "../../system/dialog.ts";
import { windowSystem } from "../../gui/internal/widgets/window.ts";
import { YoreError } from "../../std/errors.ts";
import { terminalIO } from "./terminal-io.ts";
import type { DesktopLayerKind } from "../../system/wallpaper/internal/desktop-layer.ts";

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
  /** Program.resource: reads a file beside its project (a built-in made
   *  app's own folder). Absent: it has none. */
  readonly resource?: (name: string) => Promise<Uint8Array>;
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
  onQuit(): void;
}

function codeOf(project: ProjectDoc, unit: string): string {
  return (
    project.forms.find((f) => f.id === unit)?.doc.code ??
    project.modules.find((m) => m.id === unit)?.code ??
    ""
  );
}

export function madeAppInstance(id: string, deps: MadeAppDeps): MadeAppInstance {
  let handle: RunHandle | null = null;
  /** Project Properties ▸ App ▸ Launch, of the program running. */
  let launch: "raise" | "new-window" = "raise";
  let starting: Promise<void> | null = null;
  let quitting = false;

  async function start(): Promise<void> {
    let program: MadeAppProgram;
    try {
      program = await deps.load();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await deps.alert(`The app could not be opened: ${message}`, id);
      if (!quitting) deps.quit();
      return;
    }
    if (quitting) return;
    launch = program.project.project.app.launch;
    const errors: string[] = [];
    let started = false;
    let over = false;
    const run = deps.startRun(
      program.project,
      {
        output: (entry) => {
          if (entry.kind === "error") errors.push(entry.text);
        },
        print: () => {},
        state: (state) => {
          if (state === "running") started = true;
          if (state !== "ended" || over) return;
          over = true;
          handle = null;
          if (quitting) return;
          // A run that never started (a compile error, no startup object)
          // would otherwise vanish without a word.
          const why = started ? null : errors[0];
          void (why ? deps.alert(why, program.title) : Promise.resolve()).then(() => {
            if (!quitting) deps.quit();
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
        path: program.path,
        placeKey: id,
        ...(program.file ? { file: program.file } : {}),
        // Only the libraries it was made with: a made app is a build.
        readLibrary: async (path) => program.libraries?.[path] ?? null,
        ...(program.resource ? { readResource: program.resource } : {}),
      },
    );
    // A run that ended before startRun returned is already over.
    if (!over) handle = run;
  }

  async function ensureStarted(): Promise<RunHandle | null> {
    if (!handle) await (starting ??= start().finally(() => (starting = null)));
    return handle;
  }

  async function show(): Promise<void> {
    if (handle) {
      if (launch === "new-window") handle.newWindow();
      else handle.raise();
      handle.deliver({ kind: "launch" });
      return;
    }
    await ensureStarted();
  }

  async function openFile(entry: unknown): Promise<void> {
    const e = (entry ?? {}) as { id?: unknown; appId?: unknown; path?: unknown };
    if (deps.isSelf(e) || typeof e.path !== "string" || !e.path) return show();
    const paths = [e.path];
    (await ensureStarted())?.deliver({ kind: "open", paths });
  }

  async function openUrl(url: string | URL, parsed?: unknown): Promise<void> {
    const raw = String(url);
    const p = (parsed ?? {}) as { scheme?: unknown; rest?: unknown };
    const colon = raw.indexOf(":");
    const scheme = typeof p.scheme === "string" ? p.scheme : raw.slice(0, Math.max(0, colon));
    const rest = typeof p.rest === "string" ? p.rest : raw.slice(colon + 1);
    (await ensureStarted())?.deliver({ kind: "url", url: raw, scheme: scheme.toLowerCase(), rest });
  }

  async function callVerb(verb: string, args: unknown): Promise<unknown> {
    const run = await ensureStarted();
    if (!run) throw new Error("The app could not start.");
    return run.callVerb(verb, args);
  }

  return {
    show,
    callVerb,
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
  stop(): void;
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
    let program: MadeAppProgram;
    try {
      program = await deps.load();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      active = false;
      await deps.alert(`The app could not be opened: ${message}`, id);
      deps.quit();
      return;
    }
    if (!active) return;
    const errors: string[] = [];
    let started = false;
    let over = false;
    const run = deps.startRun(
      program.project,
      {
        output: (entry) => {
          if (entry.kind === "error") errors.push(entry.text);
        },
        print: () => {},
        state: (state) => {
          if (state === "running") started = true;
          if (state !== "ended" || over) return;
          over = true;
          handle = null;
          if (!active) return;
          active = false;
          const why = started ? null : errors[0];
          void (why ? deps.alert(why, program.title) : Promise.resolve()).then(() => deps.quit());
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
        path: program.path,
        placeKey: id,
        ...(program.file ? { file: program.file } : {}),
        readLibrary: async (path) => program.libraries?.[path] ?? null,
        ...(program.resource ? { readResource: program.resource } : {}),
        // Escape leaves through the registry, which stops it.
        desktop: { kind },
      },
    );
    if (!over) handle = run;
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
    hideWindow: (win) => hideWindowGroup(win),
    isShowing: (win) => {
      if (win.lifecycle !== "mounted") return false;
      const state = windowSystem(win).frameState();
      return !state.closed && !state.minimized;
    },
    alert: async (message, title) => {
      await alertDialog(message, { title });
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

/** A record's libraries field: only its string entries. */
function textRecord(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) if (typeof v === "string") out[k] = v;
  return out;
}

/** A made app whose project is a file (the Droplets folder's `.wrench`),
 *  read fresh at each launch so a re-made app runs its new build. */
export function madeAppFileModule(id: string, inode: string) {
  return madeAppModule(id, fileProgram(inode), (entry) => entry.appId === id || entry.id === inode);
}

/** A terminal project runs as a command when `open` is called from a shell.
 * Desktop launch opens a Terminal tab attached directly to the command. */
export function madeTerminalFileModule(id: string, inode: string) {
  const load = fileProgram(inode);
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
          for (const run of runs) run.end();
          runs.clear();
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
          const program = await load();
          if (program.project.project.app.kind !== "terminal")
            throw new Error("This is not a terminal app.");
          const io = terminalIO(args, context.stdin, context.stdout);
          let status = 0;
          const write = (sink: typeof context.stdout, line: string) =>
            sink.write(encoder.encode(line));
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
              terminal: io,
              ...(program.file ? { file: program.file } : {}),
              readLibrary: async (path) => program.libraries?.[path] ?? null,
            },
          );
          runs.add(run);
          const stop = () => run.end();
          context.signal?.addEventListener("abort", stop, { once: true });
          if (context.signal?.aborted) stop();
          try {
            await run.ended;
          } finally {
            context.signal?.removeEventListener("abort", stop);
            runs.delete(run);
            if (!runs.size) queueMicrotask(() => maybeQuit(id));
          }
          return context.signal?.aborted ? 130 : status;
        },
      };
    },
  };
}

/** A made visual whose project is a file (G5): see madeAppFileModule. */
export function madeVisualFileModule(id: string, kind: DesktopLayerKind, inode: string) {
  const isSelf = (entry: { id?: unknown; appId?: unknown }) =>
    entry.appId === id || entry.id === inode;
  return {
    create: (): MadeVisualInstance =>
      madeVisualInstance(id, kind, systemDeps(id, fileProgram(inode), isSelf)),
  };
}

/** A built-in made app (an app that ships as a committed Wrench project,
 *  shell/built-in-apps.ts): its project fetched from `url` at each
 *  launch, titled with its label. `path` is Program.path, the /Apps folder
 *  it is listed in. A project with entries (`AppSpec.entries`) runs as the
 *  entry `entry` names: from that entry's startup form. */
export function builtInProgram(
  url: string,
  title: string,
  path: string,
  entry?: string,
  libraries?: Readonly<Record<string, string>>,
): () => Promise<MadeAppProgram> {
  return async () => {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`its project ${url} is not there (${response.status}).`);
    let project = parseProject(await response.text());
    const entries = project.project.app.entries;
    if (entries.length) {
      const own = entries.find((e) => e.id === entry);
      if (!own) throw new Error(`it has no entry "${entry}".`);
      project = { ...project, project: { ...project.project, startup: own.startup } };
    }
    const bundledLibraries = Object.fromEntries(
      await Promise.all(
        Object.entries(libraries ?? {}).map(async ([importPath, file]) => {
          const libraryUrl = new URL(file, url);
          const response = await fetch(libraryUrl);
          if (!response.ok)
            throw new Error(`${libraryUrl.href} is not there (${response.status}).`);
          return [importPath, await response.text()];
        }),
      ),
    );
    return {
      project,
      title,
      path,
      libraries: bundledLibraries,
      resource: (name) => fetchResource(url, name),
    };
  };
}

/** A file beside a built-in made app's project (`name` already checked). */
async function fetchResource(projectUrl: string, name: string): Promise<Uint8Array> {
  const missing = (cause?: unknown) =>
    new YoreError(`There is no ${name} beside the project.`, "NOT_FOUND", { cause });
  let response: Response;
  let bytes: ArrayBuffer;
  // A browser answers a missing file 404; a file: URL (a test) throws.
  try {
    response = await fetch(new URL(name, projectUrl));
    bytes = await response.arrayBuffer();
  } catch (error) {
    throw missing(error);
  }
  if (!response.ok) throw missing();
  return new Uint8Array(bytes);
}

/** The registry module of a built-in made app: an app in windows, or a
 *  desktop visual for a wallpaper or screensaver. */
export function builtInAppModule(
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

/** Reads a made app's project from its file, fresh at each launch. */
function fileProgram(inode: string): () => Promise<MadeAppProgram> {
  return async () => {
    const path = ((await pathFor(inode)) as string | null) ?? "";
    const rec = (await readById(inode)) as {
      body?: unknown;
      sourcePath?: unknown;
      libraries?: unknown;
    } | null;
    if (!rec) throw new Error("its file is gone.");
    const project = parseProject(typeof rec.body === "string" ? rec.body : "");
    const file = path.slice(path.lastIndexOf("/") + 1);
    return {
      project,
      title: project.project.name || dropletStem(file),
      path: path.slice(0, path.lastIndexOf("/")) || "/",
      ...(typeof rec.sourcePath === "string" && rec.sourcePath ? { file: rec.sourcePath } : {}),
      libraries: textRecord(rec.libraries),
    };
  };
}
