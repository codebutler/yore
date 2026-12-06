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
import { alertDialog } from "../../sdk/system/dialog.ts";
import { resolveChampagneRoot, ChampagneRootUnavailableError } from "../../sdk/lib/champagne.ts";
import { GUEST_APPS, type GuestApp } from "./apps.ts";
import { buildHubView, type HubStatus, type HubView } from "./hub-view.ts";
import { createOverlayStore, type OverlayFiles } from "./overlay-store.ts";
import * as files from "../../sdk/system/files.ts";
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

export function create(context: ToolkitAppContext) {
  const status = signal<HubStatus>(READY);
  const running = signal<string | null>(null);
  const store = createOverlayStore(overlayFiles, files.appDataFolder("champagne"));
  let session: Session | null = null;
  let launching = false;
  // Set once the app quits: a launch still waiting on the network or storage
  // stops there instead of starting a session nobody owns.
  let quitting = false;
  const quitRequested = (): boolean => quitting;

  async function launch(app: GuestApp, hub: HubView): Promise<void> {
    if (session) {
      if (session.app.id === app.id) {
        session.front();
        return;
      }
      await alertDialog(
        `Quit ${session.app.name} first. Champagne runs one program at a time for now.`,
        {
          parent: hub.root,
          title: "Champagne",
        },
      );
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
      await alertDialog(`Couldn't open ${app.name}. ${reason}`, {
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

  return {
    ...app,
    async onQuit(): Promise<void> {
      quitting = true;
      const ending = session;
      session = null;
      await ending?.quit();
      await store.flush();
      await app.onQuit();
    },
  };
}
