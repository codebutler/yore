// Champagne — Mac OS X 10.6 Snow Leopard programs as Yore windows, on the
// vendored Champagne engine (vendor/champagne): a reimplemented Darwin kernel
// running Apple's real 10.6.7 libraries unmodified, with guest x86-64 on
// Unicorn in WebAssembly. The Mac OS X slot next to Executor (classic Mac OS)
// and Wine (Win32).
//
// The window is the hub (hub-view.ts): the programs that run. Opening one
// starts a session (session.ts): the engine and painter workers, and one
// chromeless Yore window per guest window. The system is the champagne-root
// package, read in place from its host piece by piece (sdk/lib/champagne.ts);
// the guest's writable layer persists in the app's data folder
// (overlay-store.ts). One program runs at a time for now.

import { toolkitApp, type ToolkitAppContext } from "../../sdk/system/windows/toolkit.ts";
import { signal } from "../../sdk/std/signal.ts";
import { alertDialog, messageDialog } from "../../sdk/system/dialog.ts";
import { notify } from "../../sdk/system/notify.ts";
import { resolveChampagneRoot, ChampagneRootUnavailableError } from "../../sdk/lib/champagne.ts";
import { GUEST_APPS, programFor, type GuestApp } from "./apps.ts";
import { buildHubView, type HubStatus, type HubView } from "./hub-view.ts";
import { createOverlayStore, type OverlayFiles } from "./overlay-store.ts";
import {
  createYoreVolume,
  errno,
  errnoOf,
  isChanged,
  type VolumeFiles,
  type YoreVolume,
} from "./yore-volume.ts";
import { keepFiles, type KeptFiles } from "../../sdk/system/emulated/keep.ts";
import * as files from "../../sdk/system/files.ts";
import { storage } from "../../sdk/system/prefs/app-state.ts";
import { onPageHide } from "../../sdk/system/host-lifecycle.ts";
import type { Session } from "./session.ts";

const READY: HubStatus = { text: "Choose a program to open.", progress: null };

// The overlay store's view of YoreFS.
const overlayFiles: OverlayFiles = {
  stat: (path) => files.stat(path),
  mkdir: (path) => files.mkdir(path),
  remove: (path) => files.remove(path),
  readText: (path) => files.readText(path),
  writeText: (path, text) => files.writeText(path, text),
  readBytes: async (path) => new Uint8Array(await (await files.readBlob(path)).arrayBuffer()),
  writeBytes: (path, bytes) => {
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>]);
    return files.write(path, {
      type: "file",
      blob,
      size: blob.size,
      mime: "application/octet-stream",
      versioning: false,
    });
  },
};

// The Yore volume's view of YoreFS.
const volumeFiles = {
  stat: (path) => files.stat(path),
  list: (path, options) => files.list(path, options),
  readBlob: (path) => files.readBlob(path),
  write: (path, record) => files.write(path, record),
  patchById: (id, partial, opts) => files.patchById(id, partial, opts),
  mkdir: (path) => files.mkdir(path),
  remove: (path) => files.remove(path),
  move: (from, to, opts) => files.move(from, to, opts),
  openWrite: (path, opts) => files.openWrite(path, opts),
  pathFor: (id) => files.pathFor(id),
  isWritablePath: (path) => files.isWritablePath(path),
  isUserReadOnly: (path) => files.isUserReadOnly(path),
  readText: (path) => files.readText(path),
  patch: (path, fields) => files.patch(path, fields),
} satisfies VolumeFiles & KeptFiles;

async function loadHints(url: string | null): Promise<readonly number[] | null> {
  if (!url) return null;
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const value: unknown = await response.json();
    return Array.isArray(value) && value.every((n) => Number.isInteger(n))
      ? (value as number[])
      : null;
  } catch {
    return null;
  }
}

const TRY_AGAIN = "Try Again";
const DONT_SAVE = "Don’t Save";

/** Saves what the guest wrote before Champagne ends. Nothing tries again after
 *  that, so the user says what becomes of a file that cannot be saved. */
async function saveAll(volume: YoreVolume): Promise<void> {
  for (let unanswered = 0; unanswered < 2; ) {
    const failed = await volume.flush().then(
      () => null,
      (error: unknown) => ({ error }),
    );
    const paths = volume.unsaved();
    const [first] = paths;
    if (!failed || first === undefined) break;
    const name = first.slice(first.lastIndexOf("/") + 1);
    const what =
      paths.length === 1 ? `“${name}”` : `“${name}” and ${String(paths.length - 1)} more`;
    const isFull = errnoOf(failed.error) === errno.ENOSPC;
    const answer = await messageDialog(
      isFull
        ? `The disk is too full for ${what}. Make room, then try again.`
        : `${what} could not be saved. Try again?`,
      { title: "Not Saved", icon: "warning", buttons: [TRY_AGAIN, DONT_SAVE] },
    );
    if (answer === DONT_SAVE) break;
    // Escape alone loses nothing. (Twice, or a desktop that is going, ends it.)
    unanswered = answer === null ? unanswered + 1 : 0;
  }
  volume.dropUnsaved();
}

export function create(context: ToolkitAppContext) {
  const status = signal<HubStatus>(READY);
  const running = signal<string | null>(null);
  const store = createOverlayStore(overlayFiles, files.appDataFolder("champagne"));
  // localStorage["yore.champagne.volumeDebug"]="1" logs each call the guest
  // makes on /Volumes/Yore, with its path and time.
  const volume = createYoreVolume(keepFiles(volumeFiles), files.appDataFolder("champagne"), {
    onUnsaved: (path, error) => {
      const file = path.slice(path.lastIndexOf("/") + 1);
      const isFull = errnoOf(error) === errno.ENOSPC;
      notify(
        isFull
          ? `The disk is too full for “${file}”. Make room, and it is saved.`
          : isChanged(error)
            ? `Another program changed “${file}”. Save yours with another name.`
            : `“${file}” could not be saved. Save it in another folder.`,
        { title: "Not Saved" },
      );
    },
    ...(storage.get("yore.champagne.volumeDebug") === "1"
      ? {
          trace: (op: string, path: string, ms: number) => {
            console.log(`[champagne-volume] ${op} ${path} ${ms.toFixed(1)} ms`);
          },
        }
      : {}),
  });
  // A page closed mid-session still keeps what the guest wrote, and its file ids.
  const stopPageHide = onPageHide(() => {
    void volume.flush().catch(() => {});
  });
  let session: Session | null = null;
  // Changes to Yore made outside the guest, for the running session.
  let stopWatching: AbortController | null = null;
  const dataFolder = files.appDataFolder("champagne");

  // The guest hears of files Filer and the other programs create, remove,
  // change or move, as on a Mac's own disk (its Open panel and Finder
  // update). Champagne's own data folder is left out: the overlay is saved
  // into it every few seconds and is the guest's system disk, not a document.
  function watchYore(running: Session): void {
    stopWatching?.abort();
    const controller = new AbortController();
    stopWatching = controller;
    const ours = (path: string): boolean =>
      path === dataFolder || path.startsWith(dataFolder + "/");
    files.watch(
      "/",
      (change) => {
        // Bookkeeping (a Trash stamp) changes nothing the guest sees, and its
        // own changes it knows: telling it again only fills the change ring.
        if (change.bookkeeping) return;
        const paths = [change.path, change.from, change.to].filter(
          (p): p is string => typeof p === "string" && !ours(p) && !volume.changedByGuest(p),
        );
        if (paths.length) running.notify([...new Set(paths)]);
      },
      { signal: controller.signal },
    );
  }
  let launching = false;
  // Set once the app quits: a launch still waiting on the network or storage
  // stops there instead of starting a session nobody owns.
  let quitting = false;
  const quitRequested = (): boolean => quitting;

  async function launch(
    app: GuestApp,
    hub: HubView,
    document: string | null = null,
  ): Promise<void> {
    if (session) {
      if (document) {
        // Nothing can hand a running program another document yet.
        await alertDialog(`Quit ${session.app.name} first, then open the document.`, {
          parent: hub.root,
          title: "Champagne",
        });
        return;
      }
      if (session.app.id === app.id) {
        session.front();
        return;
      }
      await alertDialog(`Quit ${session.app.name} first. Champagne runs one program at a time.`, {
        parent: hub.root,
        title: "Champagne",
      });
      return;
    }
    if (launching) return;
    launching = true;
    try {
      status.set({ text: `Opening ${app.name}…`, progress: null });
      const root = await resolveChampagneRoot();
      if (quitRequested()) return;
      const loadStart = performance.now();
      const [overlay, prefetch] = await Promise.all([store.load(), loadHints(root.hints)]);
      if (quitRequested()) return;
      console.info(
        `[champagne] overlay: ${String(overlay.length)} entries read in ${String(Math.round(performance.now() - loadStart))} ms`,
      );
      const { startSession } = await import("./session.ts");
      if (quitRequested()) return;
      const started = performance.now();
      let ended = false;
      const hasEnded = (): boolean => ended;
      const opened = await startSession({
        app,
        root,
        overlay,
        prefetch,
        volume,
        document,
        onOverlay: (changes) => {
          store.apply(changes);
        },
        onStatus: (s) => {
          const progress = s.total ? (s.done ?? 0) / s.total : null;
          status.set({
            text:
              progress !== null
                ? `${s.text}… ${String(Math.round(progress * 100))}%`
                : `${s.text}…`,
            progress,
          });
        },
        onReady: (ms) => {
          console.info(`[champagne] ${app.name} first window after ${String(Math.round(ms))} ms`);
          status.set({ text: `${app.name} is running.`, progress: null });
        },
        onExit: (code, message) => {
          ended = true;
          stopWatching?.abort();
          stopWatching = null;
          session = null;
          running.set(null);
          status.set(READY);
          void store.flush();
          if (code !== 0 && message) {
            void alertDialog(`${app.name} stopped: ${message}`, {
              parent: hub.root,
              title: "Champagne",
            });
          }
          console.info(
            `[champagne] ${app.name} ended (${String(code)}) after ${String(Math.round(performance.now() - started))} ms`,
          );
        },
      });
      if (quitRequested()) {
        await opened.quit();
        return;
      }
      // A program that already ended (a failed start) is not the running one.
      if (!hasEnded()) {
        session = opened;
        running.set(app.id);
        watchYore(opened);
      }
    } catch (error) {
      if (quitRequested()) return;
      status.set(READY);
      const reason =
        error instanceof ChampagneRootUnavailableError
          ? error.reason === "unpublished"
            ? "Mac OS X isn't available yet."
            : error.message
          : error instanceof Error
            ? error.message
            : String(error);
      await alertDialog(`Couldn’t open ${app.name}. ${reason}`, {
        parent: hub.root,
        title: "Champagne",
      });
    } finally {
      launching = false;
    }
  }

  const app = toolkitApp<HubView>(
    context,
    {
      app: "champagne",
      title: "Champagne",
      label: "Champagne",
      singleton: true,
      minimized: true,
      width: 460,
      height: 300,
      minWidth: 360,
      minHeight: 240,
    },
    (window) => {
      const hub: HubView = buildHubView(window, {
        apps: GUEST_APPS,
        status,
        running,
        onLaunch: (guest) => {
          void launch(guest, hub);
        },
      });
      return hub;
    },
  );

  // Open With ▸ Champagne: the program for the file's kind opens it where it
  // is, on /Volumes/Yore.
  async function openFile(entry: { path?: unknown } | null | undefined): Promise<void> {
    const path = typeof entry?.path === "string" ? entry.path : null;
    const hub = await app.show();
    if (!path || !hub) return;
    const program = programFor(path);
    if (!program) {
      await alertDialog("No Mac program here opens this file.", {
        parent: hub.root,
        title: "Champagne",
      });
      return;
    }
    await launch(program, hub, path);
  }

  return {
    ...app,
    openFile,
    async onQuit(): Promise<void> {
      quitting = true;
      stopWatching?.abort();
      stopPageHide();
      const ending = session;
      session = null;
      await ending?.quit();
      await saveAll(volume); // (first: with room made for it, the rest has room too)
      await store.flush();
      await app.onQuit();
    },
  };
}
