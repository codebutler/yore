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
import { quitApp } from "../../system/apps.ts";
import { hideWindowGroup } from "../../system/windows.ts";
import { alertDialog } from "../../system/dialog.ts";
import { windowSystem } from "../../gui/internal/widgets/window.ts";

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

/** The registry module for a made app: the real system behind MadeAppDeps. */
export function madeAppModule(
  id: string,
  load: () => Promise<MadeAppProgram>,
  isSelf: (entry: { id?: unknown; appId?: unknown }) => boolean = (e) => e.appId === id,
) {
  return {
    create(): MadeAppInstance {
      return madeAppInstance(id, {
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
      });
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
  return madeAppModule(
    id,
    async () => {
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
    },
    (entry) => entry.appId === id || entry.id === inode,
  );
}
