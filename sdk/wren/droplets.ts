import { defined } from "./invariants.ts";
import { valueText } from "./value-text.ts";
import { propertyAt } from "../std/record.ts";
// Droplets — script-as-app (issue #60, docs/cross-app-scripting.md §17).
// A `.wren` script or a `.wrench` project in the Droplets folder
// (dropletsDir()) is registered at boot as a synthetic registry app (id
// `droplet:<stem>`), so it launches from the Start menu, Filer, and
// `Apps.launch("droplet:<stem>")` like any other app. Both kinds share this
// one registration path, the folder watch, and the removal path (the file
// leaving the folder unregisters it). A Wren script is listed under
// Start ▸ Droplets; a Wrench project (written by Wrench's Make App, F10) is
// a made app: a Start-menu app with its own icon that runs its forms with no
// IDE (sdk/wren/runtime/made-app.ts owns that lifecycle).
//
// Wren script lifecycle mapping (runner ↔ script's `class Main is Droplet`
// statics, detected by droplet-manifest.ts's source scan; a Main that is not
// a Droplet is refused with its one-line fix, `dropletProblem`):
//   show()           → run the script top-to-bottom once, then Main.onRun()
//   openFile(entry)  → run once, then Main.onOpen(path) — files dropped
//                      onto the droplet's tile route here
//   Main.onIdle()    → polled via proc.setInterval, so the registry's
//                      sweep tears the timer down on quit
//   onQuit()         → Main.onQuit(), then VM dispose
//
// Every droplet instance owns a console window (singleton per droplet)
// that captures System.print + runtime errors — the script's output is
// visible without opening Scribe. The console IS the droplet's window:
// closing it quits the droplet (maybeQuit → onQuit → VM disposed).

import {
  list as vfsList,
  mkdir as vfsMkdir,
  stat as vfsStat,
  readBlob,
  readById,
  writeById,
  renameById,
  pathFor,
  watch as vfsWatch,
  write as vfsWrite,
  patchById,
  mkAlias,
  moveToTrash,
  uniqueName,
  folder,
} from "../system/files.ts";
import { fileOpenersHost } from "../platform/file-openers.ts";
import { invalidate as invalidateDir } from "../system/files/internal/changes.ts";
import {
  APPS,
  registerDynamicApp,
  unregisterDynamicApp,
  killApp,
  openApp,
  loadAppModule,
  getProc,
  maybeQuit,
} from "../system/apps.ts";
import { mountToolkitWindow } from "../system/windows/toolkit-app.ts";
import { dropletsDir } from "../system/scripting/internal/droplet-folder.ts";
import {
  dropletFiles as registered,
  type DropletFile,
} from "../system/scripting/internal/droplet-files.ts";
import {
  checkMayStart,
  checkStartAhead,
  mayStartAhead,
  noteAppMade,
  type FileProgram,
} from "../system/scripting/internal/script-run.ts";
import { dropletWorkerTransport } from "../system/scripting/internal/droplet-transport.ts";
import { showWindowGroup, hideWindowGroup } from "../system/windows.ts";
import { Console, StatusBar, type Window, type ConsoleEntryKind } from "../gui/toolkit.ts";
import { createVM, WATCHDOG_MESSAGE, type WrenVM } from "./index.ts";
import { ON_OPEN, openedFiles } from "./opened-files.ts";
import { notRespondingSheet } from "./not-responding.ts";
import { reportLaunchFailure } from "../system/apps/internal/launch-alert.ts";
import { startFrom, startWindow } from "../system/apps/internal/start-window.ts";
import type { DialogParent } from "../system/dialog.ts";
import { YoreError } from "../std/errors.ts";
import {
  dropletStem,
  dropletIdForStem,
  dropletIdForEntry,
  detectHandlers,
  dropletProblem,
  dropletKind,
  isWrenScript,
  dropletRegistration,
  isDropletId,
  isRegistrableDroplet,
  findMadeApp,
  madeAppRecord,
  type DropletRecord,
  type MadeAppDecl,
} from "../system/scripting/internal/droplet-manifest.ts";
import { windowSystem } from "../gui/internal/widgets/window.ts";

// The slice of a VFS entry this module reads (list/stat rows and the
// synthetic {id, name, type} records saveAsDroplet builds).
type VfsEntryLike = DropletRecord & { path?: string | null; creator?: unknown; madeFrom?: unknown };

// A structural seam over a VFS call shape whose converted signature is
// stricter than the runtime contract. A pure type adapter.
const mkdirDir = vfsMkdir as unknown as (path: string) => Promise<unknown>;

// How often a droplet's Main.onIdle() is polled. AppleScript's stay-open
// default is 30s; droplets are lighter-weight, so poll a bit faster.
const IDLE_MS = 5000;

// `registered` (droplet-files.ts) holds every registered droplet, visible AND
// hidden ephemeral runs. Keyed by registry id; inode is the VFS record id so
// renames inside the Droplets folder re-key cleanly on rescan.

/** What the registered table says of `entry`. */
function dropletFile(entry: VfsEntryLike, hidden: boolean): DropletFile {
  return {
    inode: entry.id,
    hidden,
    folder: dropletsDir(),
    saved: !hidden && typeof entry.creator === "string" && isDropletId(entry.creator),
  };
}

// The console window is a singleton, so a later create() can adopt the cached
// frame without the builder running. The Console built the first time has to
// outlive that closure or append drops every line.
const dropletConsoles = new WeakMap<Window, Console>();

/** The console built into a cached window, when this instance's builder did not run. */
export function adoptedDropletConsole(
  built: Console | null,
  remembered: Console | null,
): Console | null {
  return built ?? remembered;
}

function inodeRegisteredAs(inode: unknown) {
  for (const [id, rec] of registered) {
    if (rec.inode === inode) return id;
  }
  return null;
}

// One module per droplet id. Follows the standard factory pattern —
// the registry calls create() lazily on first launch and releases the
// instance on quit, so VM + console refs are closure-local.
function makeDropletModule(id: string, stem: string, inode: unknown) {
  function create() {
    const proc = getProc(id);
    let vm: WrenVM | null = null;
    // Set by onQuit: a VM still running Main.onQuit() (or stuck before it).
    let quitting: WrenVM | null = null;
    let quitDisposal: Promise<void> | null = null;
    const disposeQuitter = (target: WrenVM): Promise<void> => {
      if (!quitDisposal) {
        quitDisposal = target.dispose();
        // onQuit owns the original rejection, including disposal forced by its watchdog.
        void quitDisposal.catch(() => {});
      }
      return quitDisposal;
    };
    // An End aborted the interpret now finishing (roadmap W3).
    let ended = false;
    let idleBusy = false;
    let runPromise: Promise<number> | null = null;
    let handlers: ReturnType<typeof detectHandlers> | null = null;
    let allowed: Promise<string> | null = null;
    const opened = openedFiles();
    let conWin: Window | null = null;
    let conOut: Console | null = null;

    function append(text: string, kind: ConsoleEntryKind) {
      conOut?.appendEntries({ text, kind });
    }

    async function ensureConsole() {
      if (!conWin) {
        const mounted = await mountToolkitWindow(
          {
            app: id,
            singleton: true,
            title: id,
            label: stem,
            width: 480,
            height: 300,
            minimized: true,
          },
          (consoleWindow) => {
            conOut = new Console({ prompt: null, appearance: "transcript" });
            dropletConsoles.set(consoleWindow, conOut);
            consoleWindow
              .flexCol()
              .h("100%")
              .minH(0)
              .children([conOut, new StatusBar().text("Closing this console quits the droplet.")]);
          },
        );
        conWin = mounted.win;
        conOut = adoptedDropletConsole(conOut, dropletConsoles.get(conWin) ?? null);
      }
      showWindowGroup(conWin);
    }

    // The script's text, once it may run (script-run.ts asks about one not
    // written here). It is read once: what was allowed is what runs. Asked
    // before the console opens, so a refused script shows nothing.
    function scriptText() {
      return (allowed ||= (async () => {
        const rec = await readById(inode as string).catch(() => null);
        const text = rec && typeof rec.body !== "string" ? await readBlob(rec.path ?? "") : null;
        const source = (text ? await text.text() : rec?.body) || "";
        if (!dropletProblem(source))
          await checkMayStart({
            kind: "script",
            name: stem,
            path: rec?.path ?? "",
            text: source,
            parent: startWindow(id),
          });
        return source;
      })().catch((error: unknown) => {
        // The next launch asks again; until then the droplet is not running.
        allowed = null;
        maybeQuit(id);
        throw error;
      }));
    }

    // Interpret the script once per instance. Subsequent launches
    // and onOpen dispatches reuse the same VM (a droplet is "running"
    // like a stay-open AppleScript applet).
    function ensureRun() {
      return (runPromise ||= (async () => {
        const source = await scriptText();
        // Main must be a Droplet; the message gives the fixed line.
        const problem = dropletProblem(source);
        if (problem) {
          append(problem, "error");
          return 1;
        }
        handlers = detectHandlers(source);
        append(`// running ${stem}.wren`, "info");
        // A worker VM, so a runaway script cannot freeze the desktop, and the
        // watchdog can offer End / Wait on the console window.
        const sheet = notRespondingSheet({
          parent: () => conWin,
          title: stem,
          name: () => `${stem}.wren`,
        });
        vm = await createVM({
          thread: "worker",
          stdlib: true,
          program: { title: () => stem, source: () => ({ text: source }) },
          methods: opened.methods,
          watchdog: {
            ...sheet,
            onNotResponding(control) {
              // Nobody is left to ask: the droplet is quitting.
              if (quitting) {
                void disposeQuitter(quitting).catch(() => {});
              } else sheet.onNotResponding(control);
            },
          },
          write: (s: string) => {
            const trimmed = s.replace(/\n$/, "");
            if (trimmed) append(trimmed, "stdout");
          },
          onError: (_type: number, module: string, line: number, message: string) => {
            if (message === WATCHDOG_MESSAGE) ended = true;
            // A runtime error's own record has no line; its frames follow.
            append(line < 0 ? message : `${module || "main"}:${String(line)}: ${message}`, "error");
          },
        });
        const result = await vm.interpret(source);
        if (result !== 0) append(`// script ${outcome("failed to load")}`, "error");
        if (result === 0 && handlers.onIdle) {
          proc.setInterval(() => {
            // One at a time: a slow or stuck onIdle must not queue up more.
            if (!vm || idleBusy) return;
            idleBusy = true;
            void dispatch("Main.onIdle()").finally(() => (idleBusy = false));
          }, IDLE_MS);
        }
        return result;
      })());
    }

    function outcome(failed: string) {
      const text = ended ? "ended (not responding)" : failed;
      ended = false;
      return text;
    }

    async function dispatch(call: string, name = call) {
      if (!vm) return;
      try {
        const result = await vm.interpret(call);
        if (result !== 0) append(`// ${name} ${outcome("failed")}`, "error");
      } catch (e) {
        append(
          `// ${name} threw: ${valueText((e as { message?: unknown } | null)?.message || e)}`,
          "error",
        );
      }
    }

    async function show() {
      await scriptText();
      await ensureConsole();
      const result = await ensureRun();
      if (result === 0 && handlers?.onRun) await dispatch("Main.onRun()");
    }

    function hide() {
      if (conWin) hideWindowGroup(conWin);
    }

    function isVisible() {
      // frameState() throws once the console window is detached.
      if (!conWin || conWin.lifecycle !== "mounted") return false;
      const state = windowSystem(conWin).frameState();
      return !state.closed && !state.minimized;
    }

    // Files routed here by the file-opener (creator = droplet id) and
    // by drag-drop onto the droplet's tile. The droplet's own script
    // double-clicked in Filer arrives as `entry` too — that's a launch,
    // not an onOpen.
    async function openFile(entry: { id?: unknown; path?: unknown } | null | undefined) {
      if (!entry || entry.id === inode) return show();
      await scriptText();
      await ensureConsole();
      const result = await ensureRun();
      if (result !== 0) return;
      if (handlers?.onOpen) {
        await dispatch(opened.call(valueText(entry.path)), ON_OPEN);
      } else {
        append(`// no onOpen(path) handler — ignored ${valueText(entry.path)}`, "error");
      }
    }

    // Register-swept by the registry: the idle interval dies in
    // sweepRecord; this flushes the script's own teardown. interpret is
    // queued, so dispose chains after Main.onQuit() completes.
    async function onQuit() {
      const v = vm;
      vm = null;
      runPromise = null;
      if (!v) return;
      // A hung script never reaches Main.onQuit(); its worker must not spin
      // on after the droplet is gone. The watchdog disposes it if it hangs
      // from here on.
      quitting = v;
      if (v.watchdog?.notResponding()) {
        await disposeQuitter(v);
        return;
      }
      const done = handlers?.onQuit ? v.interpret("Main.onQuit()") : Promise.resolve();
      await done.catch(() => {});
      await disposeQuitter(v);
    }

    return { show, hide, isVisible, openFile, onQuit };
  }

  return { create };
}

/** The script at `path` as app `id` of a process of its own (`yore-wap`). */
export async function scriptFileModule(id: string, path: string) {
  const entry = await vfsStat(path);
  if (!entry) throw new YoreError(`There is no script ${path}`, "ENOENT");
  return makeDropletModule(id, dropletStem(entry.name), entry.id);
}

/** Whether a made saver may start (its row's `mayStart`). `load` reads its
 *  program and asks `admit` about it, as its launch does. */
export async function saverMayStart(
  id: string,
  name: string,
  load: (admit: (program: FileProgram) => Promise<void>) => Promise<unknown>,
  ask: boolean,
): Promise<boolean> {
  try {
    await load(async (program) => {
      if (!(await mayStartAhead(id, program, ask)))
        throw new YoreError(`${name} is asked about first`, "CANCELLED");
    });
    return true;
  } catch (error) {
    // Nobody is there to read why; the next saver plays.
    if (ask) reportLaunchFailure({ id, label: name }, error);
    return false;
  }
}

// ── Registration ─────────────────────────────────────────────────────

// The registry entry for one droplet file under `id`. Re-registering the
// same id replaces the row in place (a re-made app's new icon) without
// touching a running instance.
function registerAs(id: string, entry: VfsEntryLike, hidden: boolean) {
  const { kind, ...fields } = dropletRegistration(entry, hidden);
  const { appKind, ...row } = "appKind" in fields ? fields : { ...fields, appKind: "app" as const };
  const stem = row.label;
  const inode = entry.id as string;
  const verbNames = "verbs" in row && row.verbs ? Object.keys(row.verbs) : [];
  const admit = (program: FileProgram) => checkMayStart({ ...program, parent: startWindow(id) });
  registerDynamicApp(id, {
    ...row,
    // A made wallpaper or screensaver is a desktop visual: the
    // registry starts and stops it instead of showing windows.
    kind: appKind === "terminal" ? "app" : appKind,
    module:
      kind === "wrench"
        ? // Lazy: the Wrench runtime loads on the made app's first launch,
          // never at boot.
          appKind === "terminal"
          ? () =>
              import("./runtime/made-app.ts").then((m) =>
                m.madeTerminalFileModule(id, inode, admit),
              )
          : appKind === "app"
            ? () =>
                import("./runtime/made-app.ts").then((m) => m.madeAppFileModule(id, inode, admit))
            : () =>
                import("./runtime/made-app.ts").then((m) =>
                  m.madeVisualFileModule(id, appKind, inode, (program) =>
                    checkStartAhead(id, program),
                  ),
                )
        : () => Promise.resolve(makeDropletModule(id, stem, inode)),
    // A made app opens the project it was made from in Wrench, wherever it
    // is shown (Start menu, /Apps, Filer, a shortcut).
    ...(kind === "wrench"
      ? { contextItems: () => [{ label: "Open in Wrench", action: () => openMadeAppSource(id) }] }
      : {}),
    ...(kind === "wrench" && appKind === "saver"
      ? {
          mayStart: async (ask: boolean) => {
            const { fileProgram } = await import("./runtime/made-app.ts");
            return saverMayStart(id, stem, (admit) => fileProgram(inode, admit)(), ask);
          },
        }
      : {}),
    // Its verbs (Apps.tell) run in its program: the dispatcher finds each
    // one here and the app starts on the first.
    ...(verbNames.length ? { scripting: () => Promise.resolve(madeAppVerbs(id, verbNames)) } : {}),
  });
  registered.set(id, dropletFile(entry, hidden));
}

// Register one droplet VFS entry (a .wren script or a .wrench made app).
// `hidden` keeps it out of the Start menu (category 'shell' has no
// CATEGORY_PATHS slot) — used for ad-hoc "Run" on scripts outside the
// Droplets folder. Returns the registry id.
function registerDropletFile(entry: VfsEntryLike, { hidden = false } = {}) {
  const prior = inodeRegisteredAs(entry.id);
  if (prior) {
    // Upgrade a hidden ad-hoc registration (context-menu Run) to a
    // visible one when the file lands in the Droplets folder.
    if (!hidden && registered.get(prior)?.hidden) unregisterDroplet(prior);
    else {
      // A re-made app keeps its id; its row (icon, Start menu) follows the file.
      const now = dropletRegistration(entry, hidden);
      const app = propertyAt(APPS, prior);
      if (
        app &&
        (app.icon !== now.icon ||
          app.category !== now.category ||
          app.kind !== ("appKind" in now ? now.appKind : "app") ||
          claimsChanged(app, now))
      )
        registerAs(prior, entry, hidden);
      // Save as Droplet stamps a file that may be registered already.
      registered.set(prior, dropletFile(entry, registered.get(prior)?.hidden ?? hidden));
      return prior;
    }
  }
  const stem = dropletStem(entry.name);
  let id = dropletIdForStem(stem);
  let n = 2;
  while (propertyAt(APPS, id)) id = dropletIdForStem(`${stem}-${String(n++)}`);
  registerAs(id, entry, hidden);
  return id;
}

/** A made app's verb handlers, for the scripting dispatcher: each runs in
 *  the app's program (made-app.ts callVerb). */
export function madeAppVerbs(id: string, names: readonly string[]) {
  return Object.fromEntries(
    names.map((verb) => [
      verb,
      async (args: unknown) => {
        const app = (await loadAppModule(id)) as {
          callVerb?: (verb: string, args: unknown) => Promise<unknown>;
        };
        if (!app.callVerb) throw new Error(`${id} cannot answer ${verb}`);
        const answer = await app.callVerb(verb, args);
        // A made app can reject a verb with a structured error without
        // aborting its VM (which would also show a program error sheet).
        if (answer && typeof answer === "object" && "$error" in answer) {
          const error = (answer as { $error: unknown }).$error;
          if (
            error &&
            typeof error === "object" &&
            "code" in error &&
            typeof error.code === "string" &&
            "message" in error &&
            typeof error.message === "string"
          ) {
            throw new YoreError(error.message, error.code);
          }
        }
        return answer;
      },
    ]),
  );
}

/** Whether a re-made app's declarations (file types, scheme, New ▸ rows,
 *  packages, verbs, events) differ from its registered row's. */
function claimsChanged(app: object, now: object): boolean {
  const claims = (row: object) => {
    const r = row as Record<string, unknown>;
    return JSON.stringify([
      r.scheme,
      r.opens,
      r.openExts,
      r.secondaryOpens,
      r.fileActions,
      r.creates,
      r.packages,
      r.credits,
      r.verbs,
      r.events,
    ]);
  };
  return claims(app) !== claims(now);
}

function unregisterDroplet(id: string) {
  killApp(id);
  unregisterDynamicApp(id);
  registered.delete(id);
}

async function ensureDropletsDir() {
  const droplets = dropletsDir();
  // The data folder, then Droplets inside it (mkdir is not recursive).
  for (const p of [droplets.slice(0, droplets.lastIndexOf("/")), droplets]) {
    try {
      await mkdirDir(p);
    } catch (e) {
      const err = e as { code?: unknown } | null;
      if (err?.code !== "EEXIST" && err?.code !== "EISDIR") throw e;
    }
  }
}

async function rescan() {
  let items: VfsEntryLike[] = [];
  try {
    items = await vfsList(dropletsDir());
  } catch {
    return;
  }
  const droplets = items.filter(isRegistrableDroplet);
  const liveInodes = new Set(droplets.map((e) => e.id));
  // Drop registrations whose file left the folder (deleted, trashed,
  // moved out). Hidden ephemeral registrations point outside the folder
  // and are left alone.
  // (Deleting entries mid-iteration is safe on a Map.)
  for (const [id, rec] of registered) {
    if (rec.hidden) continue;
    if (!liveInodes.has(rec.inode)) unregisterDroplet(id);
  }
  // Renames re-key: the stale id is dropped above only when the inode
  // vanished, so handle stem changes explicitly.
  for (const entry of droplets) {
    const id = inodeRegisteredAs(entry.id);
    if (id && APPS[id]?.label !== dropletStem(entry.name)) unregisterDroplet(id);
  }
  for (const entry of droplets) registerDropletFile(entry);
  invalidateDir(dropletsDir());
}

// The droplet app provider — the shell's app table registers it
// (registerAppProvider) and boot starts it before the Startup folder runs,
// so a Startup alias to a droplet launches normally. Scans the Droplets
// folder, registers each script, and watches the folder so adds /
// removes / renames re-register live.
export async function restoreDroplets() {
  await ensureDropletsDir();
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let running: Promise<void> = Promise.resolve();
  let watcher: ReturnType<typeof vfsWatch> | null = null;
  const scan = () => {
    running = running.catch(() => {}).then(() => (closed ? undefined : rescan()));
    return running;
  };
  const stop = async () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    watcher?.cancel();
    await running.catch(() => {});
    for (const id of registered.keys()) unregisterDroplet(id);
  };
  try {
    await scan();
    watcher = vfsWatch(dropletsDir(), () => {
      clearTimeout(timer);
      timer = setTimeout(() => void scan().catch(() => {}), 100);
    });
    return stop;
  } catch (error) {
    await stop();
    throw error;
  }
}

// ── Entry points for Filer / Scribe ──────────────────────────────────

// Context-menu "Run" on a Wren script. A registered droplet opens through
// its app id; anything else gets a hidden ad-hoc registration
// so the run still flows through the standard droplet lifecycle
// (console window, process record, quit-on-close). `parent` is the window it
// is run from (a Filer folder), which the question about it is a sheet on.
export async function runWrenEntry(
  entry: VfsEntryLike | null | undefined,
  parent: DialogParent = null,
) {
  if (!entry) return;
  if (!isWrenScript(entry))
    throw new YoreError(`${String(entry.name)} is not a Wren script.`, "EINVAL");
  const id = inodeRegisteredAs(entry.id) || registerDropletFile(entry, { hidden: true });
  await startFrom(parent, id, () => openApp(id));
}

// Drag-drop onto a droplet tile (a script Save as Droplet marked, or a made
// app): route each dropped path to the droplet's openFile → Main.onOpen(path).
// `parent` is the window the tile is in, as in runWrenEntry.
export async function openPathsWithDroplet(
  tileEntry: { id?: unknown; appId?: unknown; type?: string; creator?: unknown },
  paths: string[],
  parent: DialogParent = null,
) {
  const id = dropletIdForEntry(tileEntry as Parameters<typeof dropletIdForEntry>[0]);
  const app = id ? propertyAt(APPS, id) : undefined;
  if (!id || !app) return;
  let mod: Awaited<ReturnType<typeof loadAppModule>>;
  try {
    mod = await loadAppModule(id);
  } catch (error) {
    reportLaunchFailure({ id, label: app.label || id }, error);
    throw error;
  }
  for (const p of paths) {
    const s = await vfsStat(p).catch(() => null);
    if (s) {
      if (!mod.openFile) throw new Error(`Droplet ${id} has no openFile entry point`);
      try {
        await startFrom(parent, id, () => mod.openFile?.(s));
      } catch (error) {
        // The user refused to run it (no alert), or it could not start.
        reportLaunchFailure({ id, label: app.label || id }, error);
        return;
      }
    }
  }
}

/** Where any `.wren` file runs and takes files, a droplet is one that is at
 *  hand: on the desktop. */
async function moveToDesktop(inode: string): Promise<string> {
  const path = await pathFor(inode);
  if (!path) throw new Error("saveAsDroplet: record not found");
  const at = path.lastIndexOf("/");
  const name = /\.wren$/i.test(path) ? path.slice(at + 1) : `${path.slice(at + 1)}.wren`;
  const desktop = folder("desktop");
  if (path !== `${desktop}/${name}`) {
    const to = await vfsStat(desktop);
    if (!to) throw new YoreError(`There is no folder ${desktop}`, "ENOENT");
    await renameById(inode, { name: await uniqueName(desktop, name), parentId: to.id });
  }
  return dropletIdForStem(dropletStem(name));
}

// Scribe's "Save as Droplet" — move the script (inode-preserving, so
// the open editor window follows) into the Droplets folder, stamp its
// creator with the droplet id so double-click routes to Run instead of
// Scribe, and register it. Returns the registry id.
export async function saveAsDroplet(inode: string) {
  const remote = dropletWorkerTransport();
  if (remote) return remote.saveAsDroplet(inode);
  if (fileOpenersHost()?.runScript) return moveToDesktop(inode);
  await ensureDropletsDir();
  const dir = await vfsStat(dropletsDir());
  const curPath = await pathFor(inode);
  if (!curPath) throw new Error("saveAsDroplet: record not found");
  let name = curPath.slice(curPath.lastIndexOf("/") + 1);
  if (!/\.wren$/i.test(name)) name += ".wren";
  // Unique name within the folder (skip when already there).
  const siblings: VfsEntryLike[] = await vfsList(dropletsDir()).catch(() => []);
  const taken = new Set(siblings.filter((e) => e.id !== inode).map((e) => e.name));
  if (taken.has(name)) {
    const stem = dropletStem(name);
    let n = 2;
    while (taken.has(`${stem} ${String(n)}.wren`)) n++;
    name = `${stem} ${String(n)}.wren`;
  }
  if (curPath !== dropletsDir() + "/" + name) {
    await renameById(inode, { name, parentId: defined(dir, "dir must exist").id }); // ensureDropletsDir created it
  }
  const id = registerDropletFile({ id: inode, name, type: "wren" });
  // Stamp creator so the file-opener routes double-click to the droplet.
  const rec = await readById(inode);
  await writeById(inode, { type: "wren", creator: id, body: rec.body || "" });
  registerDropletFile({ id: inode, name, type: "wren", creator: id });
  invalidateDir(dropletsDir());
  return id;
}

// ── Made apps: Wrench's Make App (F10) ──────────────────────────────

/** A made app as Make App last left it, for the dialog's defaults. */
export interface MadeAppInfo {
  readonly path: string;
  readonly name: string;
  /** Its bare icon name ("" = Wrench's). */
  readonly icon: string;
  readonly startMenu: boolean;
  readonly desktop: boolean;
}

export interface MakeAppRequest {
  /** The project's own file (inode): re-making it updates the same app. */
  readonly sourceId: string;
  /** The app's name: its file stem, Start-menu label and registry id. */
  readonly name: string;
  /** The serialized project snapshot the app runs. */
  readonly body: string;
  /** Bare icon name ("" = Wrench's). */
  readonly icon: string;
  readonly startMenu: boolean;
  readonly desktop: boolean;
  /** The project's app block as stored (project-model's appSpecRecord,
   *  validated there; null: every default): its file types, scheme, New ▸
   *  rows and packages, stamped on the record for registration to read. */
  readonly app: object | null;
  /** The project's own file (its relative imports resolve against it). */
  readonly sourcePath?: string;
  /** The libraries it imports, by absolute path (libraries.ts
   *  snapshotLibraries): the app runs these, not the files as they are later. */
  readonly libraries?: Readonly<Record<string, string>>;
}

async function madeAppEntry(sourceId: string): Promise<VfsEntryLike | null> {
  const items: VfsEntryLike[] = await vfsList(dropletsDir()).catch(() => []);
  return findMadeApp(items, sourceId);
}

/** Desktop aliases that open the made app at any of `paths`. */
async function desktopAliases(paths: readonly string[]) {
  const items: (VfsEntryLike & { target?: unknown })[] = await vfsList(folder("desktop")).catch(
    () => [],
  );
  return items.filter((e) => e.type === "alias" && paths.includes(e.target as string));
}

/** The app `sourceId` was made into, or null before its first Make App. */
export async function madeAppFor(sourceId: string): Promise<MadeAppInfo | null> {
  const entry = await madeAppEntry(sourceId);
  if (!entry?.path) return null;
  return {
    path: entry.path,
    name: dropletStem(entry.name),
    icon: entry.icon?.base.replace(/^px-/, "") ?? "",
    startMenu: entry.startMenu !== false,
    desktop: (await desktopAliases([entry.path])).length > 0,
  };
}

/** Make App: write the project snapshot into the Droplets folder as a made
 *  app and register it, or update the app this project was made into before
 *  (same file, same id, so a pinned or aliased app keeps working). The
 *  Desktop shortcut is an alias to the file. Returns the app's id. */
export async function makeApp(req: MakeAppRequest): Promise<{ id: string; updated: boolean }> {
  await ensureDropletsDir();
  const items: VfsEntryLike[] = await vfsList(dropletsDir()).catch(() => []);
  const existing = findMadeApp(items, req.sourceId);
  const fileName = `${req.name}.wrench`;
  const clash = items.find(
    (e) =>
      e.id !== existing?.id &&
      dropletKind(e) !== null &&
      dropletStem(e.name).toLowerCase() === req.name.toLowerCase(),
  );
  if (clash) throw new Error(`The Droplets folder already has ${String(clash.name)}.`);
  const record = madeAppRecord({
    body: req.body,
    stem: req.name,
    icon: req.icon,
    startMenu: req.startMenu,
    sourceId: req.sourceId,
    app: req.app as MadeAppDecl | null,
    ...(req.sourcePath ? { sourcePath: req.sourcePath } : {}),
    ...(req.libraries ? { libraries: req.libraries } : {}),
  });
  const path = `${dropletsDir()}/${fileName}`;
  await noteAppMade(req.sourceId, req.body, req.libraries ?? {}, {
    text: req.body,
    imported: Object.values(req.libraries ?? {}),
  });
  let inode: string;
  if (existing) {
    inode = existing.id as string;
    if (existing.name !== fileName) await renameById(inode, { name: fileName });
    await writeById(inode, record);
  } else {
    await vfsWrite(path, record);
    inode = defined(await vfsStat(path), "(await vfsStat(path)) must exist").id as string;
  }
  // Register now rather than on the folder watch's next tick.
  await rescan();
  const id = inodeRegisteredAs(inode);
  if (!id) throw new Error("Make App: the app did not register.");

  const aliases = await desktopAliases([path, ...(existing?.path ? [existing.path] : [])]);
  if (req.desktop && !aliases.length) {
    await mkAlias(`${folder("desktop")}/${await uniqueName(folder("desktop"), req.name)}`, path, {
      icon: record.icon,
    });
  } else if (req.desktop) {
    for (const alias of aliases) {
      // A patch, so the shortcut keeps its place on the desktop.
      if (alias.target !== path || alias.icon?.base !== record.icon.base)
        await patchById(alias.id as string, { target: path, icon: record.icon });
    }
  } else {
    for (const alias of aliases) if (alias.path) await moveToTrash(alias.path);
  }
  invalidateDir(folder("desktop"));
  return { id, updated: !!existing };
}

/** Uninstall a made app: the droplet removal path (its file leaves the
 *  Droplets folder, so the folder watch unregisters it), plus its Desktop
 *  shortcut. Both go to the Trash, so Restore brings them back. */
export async function uninstallMadeApp(sourceId: string): Promise<void> {
  const entry = await madeAppEntry(sourceId);
  if (!entry?.path) return;
  for (const alias of await desktopAliases([entry.path]))
    if (alias.path) await moveToTrash(alias.path);
  await moveToTrash(entry.path);
  await rescan();
}

/** Open the project made app `id` was made from in Wrench (its own file when
 *  that project is gone). */
async function openMadeAppSource(id: string): Promise<void> {
  const path = await madeAppSourcePath({ appId: id });
  const source = path ? await vfsStat(path) : null;
  if (!source) return;
  const { openEntryWith } = await import("../system/files/internal/file-opener.ts");
  await openEntryWith("wrench", source);
}

/** Where to edit a made app: the project it was made from while that still
 *  exists outside the Trash, else the made app's own file. Accepts the made
 *  app's file entry or its registry entry (/Apps/<Name>.app). Null for
 *  anything that is not a made app. */
export async function madeAppSourcePath(entry: {
  id?: unknown;
  appId?: unknown;
  type?: string;
  creator?: unknown;
}): Promise<string | null> {
  const id =
    dropletIdForEntry(entry as Parameters<typeof dropletIdForEntry>[0]) ||
    inodeRegisteredAs(entry.id);
  const inode = id ? registered.get(id)?.inode : null;
  if (typeof inode !== "string") return null;
  const rec = (await readById(inode).catch(() => null)) as {
    type?: string;
    madeFrom?: unknown;
  } | null;
  if (rec?.type !== "wrench") return null;
  const source = typeof rec.madeFrom === "string" ? await pathFor(rec.madeFrom) : null;
  if (source && !source.startsWith(`${folder("trash")}/`)) return source;
  return await pathFor(inode);
}
