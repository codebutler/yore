// Wren droplets — script-as-app (issue #60, docs/cross-app-scripting.md
// §17). A `.wren` file under /Home/Library/Scripts/Droplets/ is
// registered at boot as a synthetic registry app (id `droplet:<stem>`),
// so it launches from the Start menu (Droplets shell shortcut), Filer, and
// `App.launch("droplet:<stem>")` like any other app.
//
// Lifecycle mapping (runner ↔ script's `class Main` statics, detected
// by droplet-manifest.js's source scan):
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
  readById,
  writeById,
  renameById,
  pathFor,
  subscribe as vfsSubscribe,
  invalidate as vfsInvalidate,
} from "../vfs/index.ts";
import {
  APPS,
  registerDynamicApp,
  unregisterDynamicApp,
  killApp,
  openApp,
  loadAppModule,
  getProc,
} from "../app-registry.ts";
import { mountToolkitWindow } from "../gui-app.ts";
import { showWindowGroup, hideWindowGroup } from "../window-actions.ts";
import { Console, StatusBar, type Window, type ConsoleEntryKind } from "../../sdk/gui/toolkit.ts";
import { createVM, WATCHDOG_MESSAGE, type WrenVM } from "../wren/index.ts";
import { notRespondingSheet } from "../wren/not-responding.ts";
import {
  DROPLETS_DIR,
  dropletStem,
  dropletIdForStem,
  dropletIdForEntry,
  detectHandlers,
} from "./droplet-manifest.ts";

// The slice of a VFS entry this module reads (list/stat rows and the
// synthetic {id, name, type} records saveAsDroplet builds).
type VfsEntryLike = { id?: unknown; name?: string; type?: string; path?: string | null };

// Structural seams over VFS call shapes whose converted signatures are
// stricter than the runtime contract (single-arg invalidate, event-union
// subscribe). Pure type adapters — no behavior change.
const invalidateDir = vfsInvalidate as unknown as (path: string) => void;
const subscribeDir = vfsSubscribe as unknown as (prefix: string, fn: () => void) => () => void;
const mkdirDir = vfsMkdir as unknown as (path: string) => Promise<unknown>;

// How often a droplet's Main.onIdle() is polled. AppleScript's stay-open
// default is 30s; droplets are lighter-weight, so poll a bit faster.
const IDLE_MS = 5000;

// id → { inode } for every registered droplet (visible AND hidden
// ephemeral runs). Keyed by registry id; inode is the VFS record id so
// renames inside the Droplets folder re-key cleanly on rescan.
const registered = new Map<string, { inode: unknown }>();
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
    // An End aborted the interpret now finishing (roadmap W3).
    let ended = false;
    let idleBusy = false;
    let runPromise: Promise<number> | null = null;
    let handlers: ReturnType<typeof detectHandlers> | null = null;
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
            conOut = new Console({ prompt: false, appearance: "transcript" });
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

    // Read + interpret the script once per instance. Subsequent launches
    // and onOpen dispatches reuse the same VM (a droplet is "running"
    // like a stay-open AppleScript applet).
    function ensureRun() {
      return (runPromise ||= (async () => {
        const rec = await readById(inode as string).catch(() => null);
        const source = rec?.body || "";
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
          watchdog: {
            ...sheet,
            onNotResponding(control) {
              // Nobody is left to ask: the droplet is quitting.
              if (quitting) quitting.dispose();
              else sheet.onNotResponding(control);
            },
          },
          write: (s: string) => {
            const trimmed = s.replace(/\n$/, "");
            if (trimmed) append(trimmed, "stdout");
          },
          onError: (_type: number, module: string, line: number, message: string) => {
            if (message === WATCHDOG_MESSAGE) ended = true;
            // A runtime error's own record has no line; its frames follow.
            append(line < 0 ? message : `${module || "main"}:${line}: ${message}`, "error");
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

    async function dispatch(call: string) {
      if (!vm) return;
      try {
        const result = await vm.interpret(call);
        if (result !== 0) append(`// ${call} ${outcome("failed")}`, "error");
      } catch (e) {
        append(`// ${call} threw: ${(e as { message?: unknown } | null)?.message || e}`, "error");
      }
    }

    async function show() {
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
      const state = conWin.frameState();
      return !state.closed && !state.minimized;
    }

    // Files routed here by the file-opener (creator = droplet id) and
    // by drag-drop onto the droplet's tile. The droplet's own script
    // double-clicked in Filer arrives as `entry` too — that's a launch,
    // not an onOpen.
    async function openFile(entry: { id?: unknown; path?: unknown }) {
      if (!entry || entry.id === inode) return show();
      await ensureConsole();
      const result = await ensureRun();
      if (result !== 0) return;
      if (handlers?.onOpen) {
        await dispatch(`Main.onOpen(${JSON.stringify(entry.path)})`);
      } else {
        append(`// no onOpen(path) handler — ignored ${entry.path}`, "error");
      }
    }

    // Register-swept by the registry: the idle interval dies in
    // sweepRecord; this flushes the script's own teardown. interpret is
    // queued, so dispose chains after Main.onQuit() completes.
    function onQuit() {
      const v = vm;
      vm = null;
      runPromise = null;
      if (!v) return;
      // A hung script never reaches Main.onQuit(); its worker must not spin
      // on after the droplet is gone. The watchdog disposes it if it hangs
      // from here on.
      quitting = v;
      if (v.watchdog?.notResponding()) {
        v.dispose();
        return;
      }
      const done = handlers?.onQuit ? v.interpret("Main.onQuit()") : Promise.resolve();
      done
        .catch(() => {})
        .then(() => {
          try {
            v.dispose();
          } catch {}
        });
    }

    return { show, hide, isVisible, openFile, onQuit };
  }

  return { create };
}

// ── Registration ─────────────────────────────────────────────────────

// Register one .wren VFS entry as a droplet app. `hidden` keeps it out
// of the Start menu (category 'shell' has no CATEGORY_PATHS slot) —
// used for ad-hoc "Run" on scripts outside the Droplets folder.
// Returns the registry id.
function registerDropletFile(entry: VfsEntryLike, { hidden = false } = {}) {
  const prior = inodeRegisteredAs(entry.id);
  if (prior) {
    // Upgrade a hidden ad-hoc registration (context-menu Run) to a
    // visible one when the file lands in the Droplets folder.
    if (!hidden && APPS[prior]?.category === "shell") unregisterDroplet(prior);
    else return prior;
  }
  const stem = dropletStem(entry.name);
  let id = dropletIdForStem(stem);
  let n = 2;
  while (APPS[id]) id = dropletIdForStem(`${stem}-${n++}`);
  registerDynamicApp(id, {
    label: stem,
    kind: "app",
    category: hidden ? "shell" : "droplet",
    icon: "px-script",
    fileIcon: "px-script",
    description: `Wren droplet (${entry.name})`,
    module: () => Promise.resolve(makeDropletModule(id, stem, entry.id)),
  });
  registered.set(id, { inode: entry.id });
  return id;
}

function unregisterDroplet(id: string) {
  killApp(id);
  unregisterDynamicApp(id);
  registered.delete(id);
}

async function ensureDropletsDir() {
  for (const p of ["/Home/Library", "/Home/Library/Scripts", DROPLETS_DIR]) {
    try {
      await mkdirDir(p);
    } catch (e) {
      const err = e as { code?: unknown } | null;
      if (err?.code !== "EEXIST" && err?.code !== "EISDIR") throw e;
    }
  }
}

let rescanTimer: ReturnType<typeof setTimeout> | undefined;
async function rescan() {
  let items: VfsEntryLike[] = [];
  try {
    items = await vfsList(DROPLETS_DIR);
  } catch {
    return;
  }
  const wren = items.filter((e) => e.type === "wren" || /\.wren$/i.test(e.name || ""));
  const liveInodes = new Set(wren.map((e) => e.id));
  // Drop registrations whose file left the folder (deleted, trashed,
  // moved out). Hidden ephemeral registrations point outside the folder
  // and are left alone.
  // (Deleting entries mid-iteration is safe on a Map.)
  for (const [id, rec] of registered) {
    if (APPS[id]?.category !== "droplet") continue;
    if (!liveInodes.has(rec.inode)) unregisterDroplet(id);
  }
  // Renames re-key: the stale id is dropped above only when the inode
  // vanished, so handle stem changes explicitly.
  for (const entry of wren) {
    const id = inodeRegisteredAs(entry.id);
    if (id && APPS[id]?.label !== dropletStem(entry.name)) unregisterDroplet(id);
  }
  for (const entry of wren) registerDropletFile(entry);
  invalidateDir(DROPLETS_DIR);
}

// Boot hook — called from main.js before the Startup folder runs, so a
// Startup alias to a droplet launches normally. Scans the Droplets
// folder, registers each script, and watches the folder so adds /
// removes / renames re-register live.
export async function restoreDroplets() {
  await ensureDropletsDir();
  await rescan();
  subscribeDir(DROPLETS_DIR, () => {
    clearTimeout(rescanTimer);
    rescanTimer = setTimeout(() => rescan().catch(() => {}), 100);
  });
}

// ── Entry points for Filer / Scribe ──────────────────────────────────

// Context-menu "Run" on any .wren entry. A registered droplet opens
// through its app id; anything else gets a hidden ad-hoc registration
// so the run still flows through the standard droplet lifecycle
// (console window, process record, quit-on-close).
export async function runWrenEntry(entry: VfsEntryLike) {
  if (!entry) return;
  const id = inodeRegisteredAs(entry.id) || registerDropletFile(entry, { hidden: true });
  await openApp(id);
}

// Drag-drop onto a droplet tile (the stamped .wren file): route each
// dropped path to the droplet's openFile → Main.onOpen(path).
export async function openPathsWithDroplet(
  tileEntry: { id?: unknown; appId?: unknown; type?: string; creator?: unknown },
  paths: string[],
) {
  const id =
    dropletIdForEntry(tileEntry as Parameters<typeof dropletIdForEntry>[0]) ||
    inodeRegisteredAs(tileEntry?.id);
  if (!id || !APPS[id]) return;
  const mod = await loadAppModule(id);
  for (const p of paths) {
    const s = await vfsStat(p).catch(() => null);
    if (s) await mod.openFile!(s); // droplet modules always export openFile
  }
}

// Scribe's "Save as Droplet" — move the script (inode-preserving, so
// the open editor window follows) into the Droplets folder, stamp its
// creator with the droplet id so double-click routes to Run instead of
// Scribe, and register it. Returns the registry id.
export async function saveAsDroplet(inode: string) {
  await ensureDropletsDir();
  const dir = await vfsStat(DROPLETS_DIR);
  const curPath = (await pathFor(inode)) as string | null;
  if (!curPath) throw new Error("saveAsDroplet: record not found");
  let name = curPath.slice(curPath.lastIndexOf("/") + 1);
  if (!/\.wren$/i.test(name)) name += ".wren";
  // Unique name within the folder (skip when already there).
  const siblings: VfsEntryLike[] = await vfsList(DROPLETS_DIR).catch(() => []);
  const taken = new Set(siblings.filter((e) => e.id !== inode).map((e) => e.name));
  if (taken.has(name)) {
    const stem = dropletStem(name);
    let n = 2;
    while (taken.has(`${stem} ${n}.wren`)) n++;
    name = `${stem} ${n}.wren`;
  }
  if (curPath !== DROPLETS_DIR + "/" + name) {
    await renameById(inode, { name, parentId: dir!.id }); // ensureDropletsDir created it
  }
  const id = registerDropletFile({ id: inode, name, type: "wren" });
  // Stamp creator so the file-opener routes double-click to the droplet.
  const rec = await readById(inode);
  await writeById(inode, { type: "wren", creator: id, body: rec?.body || "" });
  invalidateDir(DROPLETS_DIR);
  return id;
}
