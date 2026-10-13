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
  let libraryReady = false;
  let netReady = false;
  let bootstrapPromise: Promise<void> | null = null;
  let unsubPeerState: (() => void) | null = null;
  let lastPeerCount = -1;

  const store = createWireStore({ ensureNet: () => bootstrap() });
  store.bindSubscriptions();

  function ensureTray(show: () => void): void {
    if (tray.has(TRAY_ID)) return;
    tray.add({
      id: TRAY_ID,
      label: "Wire",
      icon: "px-lime",
    });
    tray.onClick(TRAY_ID, show);
    tray.onContextMenu(TRAY_ID, (e) => {
      void import("../../sdk/gui/menu.ts").then(({ openContextMenu }) =>
        openContextMenu(
          e.x,
          e.y,
          new Menu().add(new Menu("Quit").onClick(() => void quitApp(APP_ID))),
          desktopEnvironment(),
        ),
      );
    });
  }

  function bootstrapLibrary(): void {
    if (libraryReady) return;
    libraryReady = true;
    library.installWatchers();
    library.scan();
  }

  function bootstrap(): Promise<void> {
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
        netReady = true;
        store.netReady.set(true);
        wishlist.start();
        await transfer.restoreFromIdb();
        unsubPeerState = peerState.subscribe(() => {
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
    return bootstrapPromise;
  }

  // Re-announce our library to peers whenever the local catalog changes.
  const unsubLibraryAnnounce = library.subscribe(() => {
    if (netReady) {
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
      onShow() {
        ensureTray(() => void toggleAppVisibility(APP_ID));
        if (!libraryReady) bootstrapLibrary();
        if (!netReady) void bootstrap();
      },
      onQuit(view) {
        view.dispose();
        tray.remove(TRAY_ID);
        if (unsubPeerState) {
          unsubPeerState();
          unsubPeerState = null;
        }
        try {
          unsubLibraryAnnounce();
        } catch {}
        try {
          wishlist.stop();
        } catch {}
        try {
          transfer.cancelAll();
        } catch {}
        try {
          net.stop();
        } catch {}
        lobby.reset();
        library.reset();
        peerState.reset();
        store.dispose();
        netReady = false;
        libraryReady = false;
        bootstrapPromise = null;
        lastPeerCount = -1;
      },
    },
  );

  return app;
}
