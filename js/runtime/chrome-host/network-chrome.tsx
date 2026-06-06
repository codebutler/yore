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
import { Window, Box, Text, Button, Icon } from "/js/ui/index.ts";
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

// Verbatim emotion port of legacy/network/style.css (.cb-network-* dial-up modal).
const DIALUP: StyleObject = { width: "100%", height: "100%", display: "flex", flexDirection: "column", background: "var(--bg-window)", boxSizing: "border-box" };
const LOGO: StyleObject = { display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", padding: "18px 12px 14px", background: "rgb(var(--c-accent) / 0.06)", borderBottom: "1px solid rgb(var(--c-accent) / 0.3)", color: "rgb(var(--c-accent) / 0.9)" };
const BODY: StyleObject = { display: "flex", flexDirection: "column", gap: "10px", padding: "14px 14px 4px", minHeight: "70px" };
const STATUS: StyleObject = { fontFamily: "'VT323', monospace", fontSize: "13px", color: "rgb(var(--c-accent) / 0.9)", fontStyle: "italic", minHeight: "17px" };
const TRACK: StyleObject = { height: "6px", background: "rgb(var(--c-accent) / 0.06)", border: "1px solid rgb(var(--c-accent) / 0.3)", overflow: "hidden", position: "relative" };
const FILL: StyleObject = { position: "absolute", left: "0", top: "0", bottom: "0", width: "0%", background: "rgb(var(--c-accent) / 0.5)", transition: "width 0.25s linear" };
const ERROR: StyleObject = { fontFamily: "'VT323', monospace", fontSize: "13px", color: "rgb(var(--c-fg) / 0.9)", background: "rgb(var(--c-accent) / 0.06)", border: "1px solid rgb(var(--c-accent) / 0.3)", padding: "5px 7px" };
const STATS: StyleObject = { margin: "0", padding: "8px 10px", background: "rgb(var(--c-accent) / 0.04)", border: "1px solid rgb(var(--c-accent) / 0.2)", fontFamily: "'Geist Mono', monospace", fontSize: "12px", display: "grid", gridTemplateColumns: "1fr auto", gap: "2px 12px", color: "rgb(var(--c-fg) / 0.85)" };
const STAT_DT: StyleObject = { letterSpacing: "0.08em", opacity: 0.7 };
const STAT_DD: StyleObject = { margin: "0", textAlign: "right", fontVariantNumeric: "tabular-nums" };
const ACTIONS: StyleObject = { padding: "10px 14px 14px", display: "flex", justifyContent: "flex-end", gap: "6px", flexWrap: "wrap", marginTop: "auto" };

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

    // v1's <dl class="cb-network-stats"> — Peers/Rooms/Relays/TX/RX label-value grid.
    const statsView = (s: PeerStats): ElementSpec => (
      <Box style={STATS}>
        <Text style={STAT_DT}>Peers</Text><Text style={STAT_DD}>{String(s.peerCount)}</Text>
        <Text style={STAT_DT}>Rooms</Text><Text style={STAT_DD}>{String(s.roomCount)}</Text>
        <Text style={STAT_DT}>TX</Text><Text style={STAT_DD}>{String(s.txMsgs)}</Text>
        <Text style={STAT_DT}>RX</Text><Text style={STAT_DD}>{String(s.rxMsgs)}</Text>
      </Box>
    );
    // v1's button visibility per state (updateModalForState): offline → Connect
    // (or Retry after an error), connecting → Cancel, online → Disconnect.
    const buttonRow = (st: NetState): ElementSpec => {
      if (st === "connecting") return <Button variant="default" onClick={() => net.cancelConnect()} data-net-cancel="">Cancel</Button>;
      if (st === "online") return <Button variant="default" onClick={() => { void net.disconnect(); }} data-net-disconnect="">Disconnect</Button>;
      const retry = !!net.getLastError();
      return <Button variant="default" onClick={() => { void net.ensureOnline(); }} data-net-connect="">{retry ? "Retry" : "Connect"}</Button>;
    };

    // Faithful port of legacy/network/template.html: logo hero (48px modem) →
    // body (status / progress / error / stats) → actions. 260px, content-sized.
    const modalSpec = (): ElementSpec => (
      <Window title="Network" instanceKey={MODAL_KEY} width={260} height={250}
        utility noTaskButton noResize noMinimize noMaximize center
        onClose={closeModal}>
        <Box style={DIALUP} data-net-modal="">
          <Box style={LOGO}><Icon name="modem" size={48} color="currentColor" /></Box>
          <Box style={BODY}>
            <Text style={STATUS} data-net-status="">{() => status().text || defaultStatusText(state())}</Text>
            {() => state() === "connecting"
              ? <Box style={TRACK}><Box style={FILL} controllerRef={(c) => createEffect(() => c.setStyle("width", `${Math.round(status().progress * 100)}%`))} /></Box>
              : null}
            {() => (state() === "offline" && net.getLastError())
              ? <Text style={ERROR}>{"Last attempt failed: " + (net.getLastError()?.message || net.getLastError()?.code || "unknown error")}</Text>
              : null}
            {() => state() === "online" ? statsView(stats()) : null}
          </Box>
          <Box style={ACTIONS}>{() => buttonRow(state())}</Box>
        </Box>
      </Window>
    );

    const showModal = (byUser: boolean): void => {
      if (byUser) userOpened = true;
      if (host || mounting) return; // guard the async mount against a double-trigger
      mounting = true;
      void activePlatform().renderer.mountWindowHost(() => modalSpec()).then((h) => { host = h; mounting = false; });
    };

    // Right-click context menu — state-reactive, matching v1's trayContext:
    // Disconnect (online) / Cancel (connecting) / Connect… (offline), + Status….
    const trayMenu = (): { label: string; onSelect: () => void }[] => {
      const items: { label: string; onSelect: () => void }[] = [];
      if (state() === "online") items.push({ label: "Disconnect", onSelect: () => { void net.disconnect(); } });
      else if (state() === "connecting") items.push({ label: "Cancel", onSelect: () => net.cancelConnect() });
      else items.push({ label: "Connect…", onSelect: () => { void net.ensureOnline(); } });
      items.push({ label: "Status…", onSelect: () => showModal(true) });
      return items;
    };
    // Tray icon — reflects state + peer count; click toggles the modal, right-
    // click opens the context menu.
    addTrayIcon({
      id: TRAY_ID,
      icon: trayGlyph(state(), stats().peerCount),
      tooltip: trayTip(state(), stats().peerCount),
      onClick: () => { if (host) requestClose(); else showModal(true); },
      contextMenu: trayMenu(),
    });
    const refreshTray = (): void => {
      updateTrayIcon(TRAY_ID, {
        icon: trayGlyph(state(), stats().peerCount),
        tooltip: trayTip(state(), stats().peerCount),
        attention: state() === "connecting",
        contextMenu: trayMenu(),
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
