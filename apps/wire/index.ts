import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import { Menu } from "../../sdk/gui/toolkit.ts";
import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
// Wire — P2P file sharing (Napster/LimeWire-style). DOM-free lifecycle over the
// sdk/gui toolkit: view.ts builds the widgets, store.ts owns the reactive domain
// model bridging the sibling `apps/wire/*.js` services, browse-window.ts is
// the per-peer "browse remote files" secondary window. This file wires the
// window lifecycle (singleton, tray-resident), the network/library/transfer
// bootstrap, the tray icon, and IDB transfer-resume. Every yore-window handle is
// opaque; all UI lives in view.ts.
//
// Tray-resident: the × hides so the network + library + in-flight transfers
// persist in the background; only quit() tears them down.

import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { confirmDialog } from "../../sdk/system/dialog.ts";
import { consent } from "../../sdk/net/peer-keys.ts";
import * as tray from "../../sdk/system/tray.ts";
import { quitApp, toggleAppVisibility } from "../../sdk/system/apps.ts";
import { createWireStore } from "./store.ts";
import { buildWireView, type WireViewHandle } from "./view.ts";
import * as net from "./net.ts";
import * as library from "./library.ts";
import * as peerState from "./peer-state.ts";
import * as transfer from "./transfer.ts";
import * as lobby from "./lobby.ts";
import * as wishlist from "./wishlist.ts";

const APP_ID = "wire";
const TRAY_ID = "wire";

export function create(context: AppFactoryContext) {
  const retirement = new AsyncRetirement();
  let quitting = false;
  const startupController = new AbortController();
  let quitCompletion: Promise<void> | null = null;
  const isLive = () => !quitting;
  const track = <T>(completion: Promise<T>): Promise<T> => {
    retirement.own(completion);
    return completion;
  };
  const disposedViews = new WeakSet<WireViewHandle>();
  const disposeView = (view: WireViewHandle): void => {
    if (disposedViews.has(view)) return;
    disposedViews.add(view);
    view.dispose();
  };
  let libraryReady = false;
  let netReady = false;
  let bootstrapPromise: Promise<void> | null = null;
  let unsubPeerState: (() => void) | null = null;
  let lastPeerCount = -1;

  const store = createWireStore({ ensureNet: () => bootstrap() });
  store.bindSubscriptions();

  function ensureTray(show: () => Promise<unknown>): void {
    if (tray.has(TRAY_ID)) return;
    tray.add({
      id: TRAY_ID,
      label: "Wire",
      icon: "px-lime",
    });
    tray.onClick(TRAY_ID, () => {
      if (isLive()) retirement.own(show());
    });
    tray.onContextMenu(TRAY_ID, (e) => {
      if (!isLive()) return;
      retirement.own(
        import("../../sdk/gui/menu.ts").then(({ openContextMenu }) => {
          if (!isLive()) return;
          return openContextMenu(
            e.x,
            e.y,
            new Menu().add(new Menu("Quit").onClick(() => quitApp(APP_ID))),
            desktopEnvironment(),
          );
        }),
      );
    });
  }

  function bootstrapLibrary(): void {
    if (!isLive() || libraryReady) return;
    libraryReady = true;
    library.installWatchers();
    library.requestScan();
  }

  function bootstrap(): Promise<void> {
    if (!isLive()) return Promise.resolve();
    if (bootstrapPromise) return bootstrapPromise;
    bootstrapPromise = (async () => {
      try {
        await net.start({
          onXfReq: transfer.handleIncomingRequest,
          onXfChunk: transfer.handleIncomingChunk,
          onXfErr: transfer.handleIncomingError,
          onXfQueued: transfer.handleIncomingQueued,
          onChat: lobby.handleIncoming,
        });
        if (!isLive()) return;
        netReady = true;
        store.netReady.set(true);
        if (!isLive()) return;
        wishlist.start();
        if (!isLive()) return;
        await transfer.restoreFromIdb(startupController.signal);
        if (!isLive()) return;
        unsubPeerState = peerState.subscribe(() => {
          if (!isLive()) return;
          const n = peerState.all().length;
          if (n > lastPeerCount) {
            lastPeerCount = n;
            if (n > 0) wishlist.onPeerJoin();
          }
        });
      } catch (e) {
        console.warn("[wire] bootstrap failed", e);
        bootstrapPromise = null;
      }
    })();
    return track(bootstrapPromise);
  }

  // Re-announce our library to peers whenever the local catalog changes.
  const unsubLibraryAnnounce = library.subscribe(() => {
    if (isLive() && netReady) {
      try {
        net.announceLibrary();
      } catch {}
    }
  });

  const app = toolkitApp<WireViewHandle>(
    context,
    {
      app: APP_ID,
      title: "Wire",
      label: "Wire",
      singleton: true,
      minimized: true,
      hideOnClose: true,
      width: 760,
      height: 520,
      minWidth: 580,
      minHeight: 380,
    },
    (window) => buildWireView(window, { store }),
    {
      async onShow(view) {
        if (!isLive()) {
          disposeView(view);
          await context.windows.close(view.root);
          return;
        }
        ensureTray(() => toggleAppVisibility(APP_ID));
        if (!libraryReady) bootstrapLibrary();
        if (!netReady) retirement.own(bootstrap());
      },
      onQuit(view) {
        if (quitting) {
          disposeView(view);
          return;
        }
        return shutdown(() => {
          disposeView(view);
        });
      },
    },
  );

  peerState.askWith(
    consent(peerState.linkOf, (peerId, pubkey) =>
      confirmDialog(
        `${peerState.nameFor(pubkey)}: ${peerState.unproven(peerId, pubkey) || "Unverified"}. ` +
          "The computer that goes by this name has not proven that it is theirs, so what it shares could come from somebody else.",
        {
          parent: app.active()?.root ?? null,
          title: "Unverified Computer",
          okLabel: "Continue Anyway",
          signal: startupController.signal,
        },
      ),
    ),
  );

  // Publish the receipt before eager cleanup: a callback may request quit again.
  // The toolkit hook disposes its view first, matching the old shutdown order.
  function shutdown(dispose: () => unknown): Promise<void> {
    if (quitCompletion) return quitCompletion;
    const completion: { resolve?: () => void; reject?: (error: unknown) => void } = {};
    const receipt = new Promise<void>((resolve, reject) => {
      completion.resolve = resolve;
      completion.reject = reject;
    });
    quitCompletion = receipt;
    const resolve = completion.resolve;
    const reject = completion.reject;
    if (!resolve || !reject) throw new Error("Wire quit completion was not initialized");
    quitting = true;
    startupController.abort();
    const failures: unknown[] = [];
    const attempt = (action: () => unknown) => {
      try {
        const result = action();
        if (result instanceof Promise) retirement.own(result);
      } catch (error) {
        failures.push(error);
      }
    };
    attempt(dispose);
    attempt(() => {
      tray.remove(TRAY_ID);
    });
    attempt(() => {
      unsubPeerState?.();
      unsubPeerState = null;
    });
    try {
      unsubLibraryAnnounce();
    } catch {}
    try {
      wishlist.stop();
    } catch {}
    try {
      retirement.own(transfer.cancelAll());
    } catch {}
    try {
      retirement.own(net.stop());
    } catch {}
    attempt(() => {
      lobby.reset();
    });
    attempt(() => library.reset());
    attempt(() => {
      peerState.reset();
    });
    attempt(() => store.dispose());
    netReady = false;
    libraryReady = false;
    bootstrapPromise = null;
    lastPeerCount = -1;
    retirement.settled().then(
      () => {
        if (failures.length === 1) reject(failures[0]);
        else if (failures.length) reject(new AggregateError(failures, "Wire cleanup failed"));
        else resolve();
      },
      (error: unknown) => {
        if (failures.length)
          reject(new AggregateError([...failures, error], "Wire cleanup and retirement failed"));
        else reject(error);
      },
    );
    return receipt;
  }

  return {
    ...app,
    show(prepare?: (view: WireViewHandle) => void) {
      if (!isLive()) return Promise.resolve(undefined);
      return track(app.show(prepare));
    },
    onQuit: () => shutdown(() => app.onQuit()),
  };
}
