// network-chrome — the v2 network surface (host chrome): the dial-up modal + the
// taskbar tray glyph, both driven by /legacy/network's networkState /
// connectStatus / peerStats bus properties. Mirrors v1's modem dial-up UX (the v1
// modal mounted a cb-window into `#content`, absent in v2; this is its replacement).
//
// Host-realm (js/runtime): subscribes to the legacy bus properties, bridges them
// to Solid signals, registers a tray icon (pc-os/tray host registry) reactive on
// state/peers, and mounts a reactive modal Window (mountWindowHost) on connect /
// tray-click — auto-closing shortly after reaching online. The capability
// (pc-os/network) is separate; this is just its UX surface.
import * as net from "/legacy/network/index.js";
import { addTrayIcon, updateTrayIcon } from "/js/runtime/capabilities/tray.ts";
import { closeWindow } from "/js/runtime/chrome-host/window-manager/index.ts";
import { activePlatform } from "/js/platform/contract.ts";
// Host-realm module: import pc-ui via the /js/ui path (the bare "pc-ui" specifier
// resolves only inside SES compartments / the import map, not the host loader).
import { Window, Box, Text, Button } from "/js/ui/index.ts";
import type { StyleObject, ElementSpec } from "/js/ui/types.ts";
import { createSignal, createRoot, createEffect } from "solid";

type NetState = "offline" | "connecting" | "online";
interface ConnectStatus { text: string; progress: number; }
interface PeerStats { peerCount: number; roomCount: number; txMsgs: number; rxMsgs: number; }

const MODAL_KEY = "network-dialup";
const TRAY_ID = "network";
const AUTO_CLOSE_MS = 1400;

const trayGlyph = (state: NetState, peers: number): string => {
  if (state !== "online") return "px-modem";
  if (peers >= 2) return "px-cellular-signal-3";
  if (peers === 1) return "px-cellular-signal-2";
  return "px-cellular-signal-0";
};
const trayTip = (state: NetState, peers: number): string => {
  if (state === "offline") return "Network — offline";
  if (state === "connecting") return "Network — connecting…";
  return peers === 0 ? "Network — online (no peers found yet)" : `Network — online (${peers} peer${peers === 1 ? "" : "s"})`;
};
const defaultStatusText = (state: NetState): string => {
  if (state === "online") return "Connected.";
  if (state === "connecting") return "Connecting…";
  return "Not connected.";
};

const BODY: StyleObject = { display: "flex", flexDirection: "column", gap: "10px", padding: "12px 14px", width: "100%", height: "100%", boxSizing: "border-box", background: "var(--bg-window)" };
const STATUS: StyleObject = { fontFamily: "'VT323', monospace", fontSize: "15px", color: "rgb(var(--c-fg) / 0.9)", minHeight: "18px" };
const ERROR: StyleObject = { fontSize: "13px", color: "rgb(var(--c-alert) / 0.95)", minHeight: "0" };
const TRACK: StyleObject = { height: "10px", border: "1px solid rgb(var(--c-accent) / 0.4)", background: "var(--bg-input)", boxSizing: "border-box", overflow: "hidden" };
const FILL: StyleObject = { height: "100%", width: "0%", background: "rgb(var(--c-accent) / 0.75)", transition: "width 120ms linear" };
const ROW: StyleObject = { display: "flex", gap: "8px", justifyContent: "flex-end", marginTop: "auto" };
const STATS: StyleObject = { display: "grid", gridTemplateColumns: "auto 1fr", columnGap: "10px", rowGap: "2px", fontFamily: "'VT323', monospace", fontSize: "14px", color: "rgb(var(--c-fg) / 0.7)" };

export function installNetworkChrome(): void {
  createRoot(() => {
    const [state, setState] = createSignal<NetState>(net.getState());
    const [status, setStatus] = createSignal<ConnectStatus>(net.connectStatus.get());
    const [stats, setStats] = createSignal<PeerStats>(net.peerStatsProp.get());

    let host: { dispose(): void } | null = null;
    let mounting = false;
    let userOpened = false;
    let autoCloseTimer: ReturnType<typeof setTimeout> | null = null;

    const clearAutoClose = (): void => { if (autoCloseTimer) { clearTimeout(autoCloseTimer); autoCloseTimer = null; } };
    const closeModal = (): void => {
      clearAutoClose();
      const h = host;
      if (!h) return;
      host = null;
      userOpened = false;
      h.dispose();
    };
    const requestClose = (): void => { if (host) closeWindow(MODAL_KEY); }; // → WM teardown → onClose → closeModal

    const statsView = (s: PeerStats): ElementSpec => (
      <Box style={STATS}>
        <Text>Peers</Text><Text>{String(s.peerCount)}</Text>
        <Text>Rooms</Text><Text>{String(s.roomCount)}</Text>
        <Text>Sent</Text><Text>{String(s.txMsgs)}</Text>
        <Text>Received</Text><Text>{String(s.rxMsgs)}</Text>
      </Box>
    );
    const buttonRow = (st: NetState): ElementSpec => {
      if (st === "connecting") {
        return <Box style={ROW}><Button variant="default" onClick={() => net.cancelConnect()} data-net-cancel="">Cancel</Button></Box>;
      }
      if (st === "online") {
        return <Box style={ROW}><Button variant="default" onClick={() => net.disconnect()} data-net-disconnect="">Disconnect</Button></Box>;
      }
      return <Box style={ROW}><Button variant="primary" onClick={() => { void net.ensureOnline(); }} data-net-connect="">Connect</Button></Box>;
    };

    const modalSpec = (): ElementSpec => (
      <Window title="Network" instanceKey={MODAL_KEY} width={320} height={220}
        utility noTaskButton noResize noMinimize noMaximize center
        onClose={closeModal}>
        <Box style={BODY} data-net-modal="">
          <Text style={STATUS} data-net-status="">{() => status().text || defaultStatusText(state())}</Text>
          {() => (state() === "offline" && net.getLastError())
            ? <Text style={ERROR}>{"Last attempt failed: " + (net.getLastError()?.message || net.getLastError()?.code || "unknown error")}</Text>
            : null}
          {() => state() === "connecting"
            ? <Box style={TRACK}><Box style={FILL} controllerRef={(c) => createEffect(() => c.setStyle("width", `${Math.round(status().progress * 100)}%`))} /></Box>
            : null}
          {() => state() === "online" ? statsView(stats()) : null}
          {() => buttonRow(state())}
        </Box>
      </Window>
    );

    const showModal = (byUser: boolean): void => {
      if (byUser) userOpened = true;
      if (host || mounting) return; // guard the async mount against a double-trigger
      mounting = true;
      void activePlatform().renderer.mountWindowHost(() => modalSpec()).then((h) => { host = h; mounting = false; });
    };

    // Tray icon — reflects state + peer count; click toggles the modal.
    addTrayIcon({
      id: TRAY_ID,
      icon: trayGlyph(state(), stats().peerCount),
      tooltip: trayTip(state(), stats().peerCount),
      onClick: () => { if (host) requestClose(); else showModal(true); },
    });
    const refreshTray = (): void => {
      updateTrayIcon(TRAY_ID, {
        icon: trayGlyph(state(), stats().peerCount),
        tooltip: trayTip(state(), stats().peerCount),
        attention: state() === "connecting",
      });
    };

    net.networkState.on((s: NetState) => {
      setState(s);
      refreshTray();
      if (s === "connecting") { clearAutoClose(); showModal(false); }
      else if (s === "online" && !userOpened) { clearAutoClose(); autoCloseTimer = setTimeout(requestClose, AUTO_CLOSE_MS); }
    });
    net.connectStatus.on((v: ConnectStatus) => setStatus(v));
    net.peerStatsProp.on((v: PeerStats) => { setStats(v); refreshTray(); });
  });
}
