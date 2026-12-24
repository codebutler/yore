// The YoreNet Status window — the dial-up card the user opens from the tray
// (Status… / tray click). On-demand chrome: split out of the fabric in issue
// #843, and loaded lazily by shell/tray/yorenet.ts the first time it's needed, so
// neither this module nor the toolkit sits in main.ts's boot graph.
//
// It is a pure view over the fabric's bus signals (networkState,
// peerStats, TOPIC_NETWORK_PROGRESS) and drives it only through the public
// API (ensureOnline / disconnect / cancelConnect).
//
// Built from sdk/gui toolkit widgets — every visual property is a fluent call,
// so there is zero style.css (the classic template.html + style.css path this
// module used to ride is retired, epic #420 Phase 4). The toolkit itself is
// lazy-loaded inside ensureModal() — same discipline as shell/run-dialog.ts.

import { mountWindow } from "../../sdk/system/windows/mount.ts";
import { showWindowGroup, hideWindowGroup } from "../../sdk/system/windows.ts";
import { setWindowCloseAction } from "../../sdk/system/windows/internal/window-policy-state.ts";
import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";
import { on as busOn } from "../../sdk/system/bus.ts";
import type { Widget } from "../../sdk/gui/toolkit.ts";
import type * as ToolkitModule from "../../sdk/gui/toolkit.ts";
import {
  ensureOnline,
  disconnect,
  cancelConnect,
  getState,
  getLastError,
  getRelayCount,
  networkState,
  peerStats,
  TOPIC_NETWORK_PROGRESS,
  type NetworkProgress,
} from "../../sdk/system/yorenet.ts";
import { onTestNetwork } from "../../sdk/system/yorenet-connection.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

type ModalWin = Awaited<ReturnType<typeof mountWindow>>;
// The modal body's controls, as toolkit WIDGETS (not raw elements) — the
// controller below drives them entirely through Widget methods
// (.text/.style/.on/.attr/.setHidden), never `.el`.
type ModalWidget = Widget;
interface ModalEls {
  connect: ModalWidget;
  retry: ModalWidget;
  cancel: ModalWidget;
  disconnect: ModalWidget;
  status: Widget;
  progress: Widget;
  error: Widget;
  progressWrap: Widget;
  stats: Widget;
  statPeers: Widget;
  statRooms: Widget;
  statRelays: Widget;
  statTx: Widget;
  statRx: Widget;
}
let modalWin: ModalWin | null = null;
let modalEls: ModalEls | null = null;
let modalPromise: Promise<ModalWin> | null = null; // in-flight ensureModal() mount, shared by concurrent callers
// True when the user explicitly opened Status (tray click or "Status…").
// The tray reads this via isStatusOpen() to skip its fail toast — the window
// already shows the error + a Retry button.
let userOpenedModal = false;

// Toolkit pieces the modal body needs — imported once, on first mount.
type ToolkitMod = typeof ToolkitModule;
interface DialupKit {
  Box: ToolkitMod["Box"];
  Icon: ToolkitMod["Icon"];
  Button: ToolkitMod["Button"];
  accent: ToolkitMod["accentColor"];
  fg: ToolkitMod["foregroundColor"];
  fr: ToolkitMod["fr"];
  autoLength: ToolkitMod["autoLength"];
}
let kitPromise: Promise<DialupKit> | null = null;
function loadKit(): Promise<DialupKit> {
  return (kitPromise ??= import("../../sdk/gui/toolkit.ts").then((m) => ({
    Box: m.Box,
    Icon: m.Icon,
    Button: m.Button,
    accent: m.accentColor,
    fg: m.foregroundColor,
    fr: m.fr,
    autoLength: m.autoLength,
  })));
}

// Toolkit widgets set `display` as an inline style (flex/grid/block), which
// beats the UA `[hidden]{display:none}` rule the classic markup relied on —
// so `Widget.setHidden` (the `hidden` attribute) is NOT equivalent here and
// show/hide instead toggles inline `display` explicitly, through the typed
// `.display()` modifier. Most widgets return to their base-sheet display;
// the statistics widget returns to the grid established by `.gridCols()`.
type HideableDisplay = "" | "grid";
const naturalDisplay = new WeakMap<ModalWidget, HideableDisplay>();
function hideable<T extends ModalWidget>(w: T, display: HideableDisplay = ""): T {
  naturalDisplay.set(w, display);
  return w;
}
function setShown(w: ModalWidget, on: boolean) {
  w.display(on ? (naturalDisplay.get(w) ?? "") : "none");
}

// Build the dial-up card as toolkit widgets — reproduces the retired
// js/network/{template.html,style.css} exactly (260px card; accent-tinted
// modem hero; italic status line; thin progress bar; error banner; connected
// stats grid; right-aligned action row). Mobile (Windows CE) fills the
// window: hero grows, body claims the middle, actions stretch to the bottom.
function buildDialupBody(kit: DialupKit): { root: Widget; els: ModalEls } {
  const { Box, Button, Icon, accent, fg, fr, autoLength } = kit;
  const mobile = isMobile();

  // Bare `px-icon px-modem` sprite span — the classic markup used a single
  // px-icon span (48px tall exactly), NOT the composited Glyph widget (whose
  // .yore-glyph wrapper is 4px taller); "port what painted".
  const modem = new Icon("modem").size(mobile ? 96 : 48);
  modem.ariaHidden();
  const logo = new Box()
    .flexCol()
    .items("center")
    .justify("center")
    .background(accent(0.06))
    .borderBottom(accent(0.3))
    .foreground(accent(0.9))
    .child(modem);
  if (mobile) logo.flexNone().padT(36).padX(20).padB(28);
  else logo.padT(18).padX(12).padB(14);

  const status = new Box()
    .foreground(accent(0.9))
    .italic()
    .minH(17)
    .size(mobile ? 16 : 13);

  const progress = new Box()
    .absolute()
    .left(0)
    .top(0)
    .bottom(0)
    .w("0%")
    .background(accent(0.5))
    .motion(["width"], 250, "linear");
  const progressWrap = new Box()
    .h(6)
    .background(accent(0.06))
    .border(accent(0.3))
    .clip()
    .relative()
    .child(progress);

  const error = new Box()
    .size(13)
    .foreground(fg(0.9))
    .background(accent(0.06))
    .border(accent(0.3))
    .padY(5)
    .padX(7);

  const statValue = () => new Box().align("right").tabularNums();
  const statLabel = (t: string) => new Box().text(t).letterSpacing(0.08).opacity(0.7);
  const statPeers = statValue();
  const statRooms = statValue();
  const statRelays = statValue();
  const statTx = statValue();
  const statRx = statValue();
  const stats = new Box()
    .gridTracks([fr(1), autoLength()])
    .gaps(2, 12)
    .padY(8)
    .padX(10)
    .background(accent(0.04))
    .border(accent(0.2))
    .mono()
    .size(12)
    .foreground(fg(0.85))
    .children([
      statLabel("Peers"),
      statPeers,
      statLabel("Rooms"),
      statRooms,
      statLabel("Relays"),
      statRelays,
      statLabel("TX"),
      statTx,
      statLabel("RX"),
      statRx,
    ]);

  const body = new Box().flexCol().child(status).child(progressWrap).child(error).child(stats);
  if (mobile) body.grow().gap(16).padT(20).padX(24).padB(20).size(16);
  else body.gap(10).padT(14).padX(14).padB(4).minH(70);

  const mkBtn = (label: string) => {
    // Plain base-sheet button face (content width) — the classic markup's
    // bare <button>s carried no min-width, so reset the toolkit Button's
    // 72px command-button minimum ("port what painted").
    const b = new Button(label).minW(0);
    if (mobile) b.grow().minH(48).size(15);
    return b;
  };
  const cancel = mkBtn("Cancel");
  const retry = mkBtn("Retry");
  const disconnectBtn = mkBtn("Disconnect");
  const connect = mkBtn("Connect");
  const actions = new Box()
    .flexRow()
    .flexWrap("wrap")
    .gap(mobile ? 10 : 6)
    .child(cancel)
    .child(retry)
    .child(disconnectBtn)
    .child(connect);
  if (mobile) {
    // Classic used `justify-content: stretch`, which flexbox treats as
    // flex-start; the buttons fill the row via `.grow()` (flex:1 1 auto)
    // regardless, so no justify is needed here.
    actions.padT(14).padX(24).padB(14);
    actions.padBSafeArea(14);
  } else {
    actions.justify("end").padT(10).padX(14).padB(14);
  }

  const root = new Box().flexCol().child(logo).child(body).child(actions);
  if (mobile) root.w("100%").h("100%");
  else root.w(260);

  for (const w of [error, progressWrap, connect, retry, cancel, disconnectBtn]) hideable(w);
  hideable(stats, "grid");

  const els: ModalEls = {
    status,
    progressWrap,
    progress,
    error,
    connect,
    cancel,
    retry,
    disconnect: disconnectBtn,
    stats,
    statPeers,
    statRooms,
    statRelays,
    statTx,
    statRx,
  };
  return { root, els };
}

async function ensureModal() {
  if (modalWin) return modalWin;
  // mountWindow is async (it adopts the shadow stylesheet), so a plain
  // `if (modalWin)` guard races if Status is opened twice quickly. Cache
  // the in-flight promise so concurrent callers share a single mount.
  if (modalPromise) return modalPromise;
  modalPromise = (async () => {
    const kit = await loadKit();
    const { root, els } = buildDialupBody(kit);
    const win = await mountWindow({
      app: "network",
      title: "YoreNet",
      minimized: true,
      utility: true,
      noMinimize: true,
      noMaximize: true,
      noTaskButton: true,
      noResize: true,
      center: true,
      isolated: true,
      // The body is sdk/gui toolkit widgets (Button etc.), so it needs the
      // layered base sheet — without it, base-sheet.js's unlayered
      // `button:hover`/`:active` rules outrank the widget's compiled
      // pseudo-state classes (issue #107; same fix as run-dialog / dialog.js).
      body: root,
    });
    modalEls = els;
    // 'network' isn't in the app registry (it's a system service), so
    // glyphForApp returns null. Pin the modem glyph directly on the window
    // so the switcher's icon slot resolves it via win.getAttribute('icon').
    win.setIcon("px-modem");
    // Route the titlebar × through hideStatusWindow() so it clears
    // userOpenedModal like every other close path (fail toasts reappear once
    // Status is gone).
    setWindowCloseAction(win, () => {
      hideStatusWindow();
    });
    els.connect.onClick(() => ensureOnline().catch(() => {}));
    els.retry.onClick(() => ensureOnline().catch(() => {}));
    els.cancel.onClick(() => {
      cancelConnect();
    });
    els.disconnect.onClick(() => disconnect());
    modalWin = win; // publish only once fully wired
    bindFabricSignals();
    updateModalForState();
    return win;
  })();
  return modalPromise;
}

/** Open the Status window (called by the tray, and by the visual harness). */
export async function openStatusWindow() {
  userOpenedModal = true;
  const frame = await ensureModal();
  updateModalForState();
  showWindowGroup(frame);
  return frame;
}

export function hideStatusWindow() {
  if (modalWin) hideWindowGroup(modalWin);
  userOpenedModal = false; // re-arm; next open decides afresh
}

/**
 * True once the user has ASKED for Status, from the click onward — including
 * the async mount, before the window exists. This is the fail-toast gate: a
 * dial that fails while Status is still mounting must not also toast, or the
 * user gets the error twice (the window is about to show it with a Retry
 * button). Cleared by hideStatusWindow().
 */
export function isStatusRequested() {
  return userOpenedModal;
}

/**
 * True while the window is actually on screen — the stricter predicate, for
 * the tray's show/hide toggle (a mid-mount click should fall through to
 * "open", not "hide something that isn't up yet").
 */
export function isStatusVisible() {
  if (!modalWin) return false;
  const state = windowSystem(modalWin).frameState();
  return state.visible && !state.closed && !state.minimized;
}

// Subscribe once, on first mount — before that there is nothing to render
// into, and the fabric's state is read fresh by updateModalForState anyway.
let bound = false;
function bindFabricSignals() {
  if (bound) return;
  bound = true;
  networkState.on(() => {
    updateModalForState();
  });
  peerStats.on(() => {
    updateModalForState();
  });
  busOn<NetworkProgress>(TOPIC_NETWORK_PROGRESS, ({ text, frac }) => {
    setStatus(text);
    if (frac != null) setProgress(frac);
  });
}

function setStatus(text: string) {
  if (!modalEls) return;
  modalEls.status.text([text, onTestNetwork() ? "Test network." : ""].filter(Boolean).join(" "));
}

function setProgress(frac: number) {
  if (!modalEls) return;
  modalEls.progress.w(String(Math.round(frac * 100)) + "%");
}

function updateModalForState() {
  if (!modalEls) return;
  const state = getState();
  const lastErr = state === "offline" ? getLastError() : null;
  // Visibility per button per state. Retry replaces Connect when the
  // previous dial failed; they do the same thing but the label tells
  // the user "you've been here before."
  setShown(modalEls.connect, state === "offline" && !lastErr);
  setShown(modalEls.retry, !!lastErr);
  setShown(modalEls.cancel, state === "connecting");
  setShown(modalEls.disconnect, state === "online");
  // Status text + error banner per state
  if (state === "offline") {
    setProgress(0);
    if (lastErr) {
      setStatus("");
      setShown(modalEls.error, true);
      modalEls.error.text(
        "Last attempt failed: " + (lastErr.message || lastErr.code || "unknown error"),
      );
    } else {
      setStatus("Not connected.");
      setShown(modalEls.error, false);
    }
  } else if (state === "online") {
    setStatus(getRelayCount() ? "Connected." : "Reconnecting: no relay answers.");
    setProgress(1);
    setShown(modalEls.error, false);
  }
  // connecting state: status/progress are driven by TOPIC_NETWORK_PROGRESS

  // Progress bar: only meaningful while a connect is in flight.
  // Hidden when offline / online (stats take over when online).
  setShown(modalEls.progressWrap, state === "connecting");

  // Stats panel: only visible while online.
  {
    setShown(modalEls.stats, state === "online");
    if (state === "online") {
      const { peerCount, roomCount, txMsgs, rxMsgs } = peerStats.get();
      modalEls.statPeers.text(String(peerCount));
      modalEls.statRooms.text(String(roomCount));
      modalEls.statRelays.text(String(getRelayCount()));
      modalEls.statTx.text(String(txMsgs));
      modalEls.statRx.text(String(rxMsgs));
    }
  }
}
