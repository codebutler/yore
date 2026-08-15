// chopper-window.ts — the DOM-owning driver for Chopper (Armor Alley homage).
// The toolkit view (view.ts) builds the Window frame + one full-bleed
// `.hostEl()` host; this file owns the ENTIRE game surface — the toolbar HUD
// (New Game / Pause / Mute / FUNDS / alert bar), the radar canvas, the main
// battlefield canvas, the order panel, the pause menu, the Net Battle lobby, the
// end-of-game / countdown overlay, and the HP/FUEL/AMMO/BASE statusbar — because
// every piece is live game HUD, not generic window chrome. Same seam as
// cam-window.ts / machines' screen-host: a typed `.ts` driver reached from
// index.ts. DOM-typed: checked with the real `dom` lib by tsconfig.drivers.json
// (whose `files` list also exempts it from the no-DOM gate), zero `any` — the
// `.hostEl()` element is cast once at entry; the .js game modules are typed
// structurally at the seam below.
//
// The simulation (game.ts), AI (ai.ts), rendering (render.ts), alerts
// (alerts.ts), sound (sound.ts), lobby (lobby.ts), and P2P transport (net.ts)
// live unchanged; this driver only wires them to the DOM + rAF loop. The
// logic below mirrors the classic index.js wireUp + loop verbatim.
//
// input.ts (#627 Phase 3 capability-host port) is DOM-FREE now — mouse
// aim/fire/bomb + pointer lock go through `sdk/platform/dom.ts`/
// `pointer-lock.ts`'s opaque handles entirely inside input.ts. The one piece
// that stays HERE is the `win.setKeyHandler` registration itself: chopper's
// hotkeys need the WM's window-activation arbitration (only fire while this
// window is active), which is a DOM-typed API input.ts can no longer touch
// once it's nodom-checked — so this driver converts each `KeyboardEvent`
// into a `KeySample` and hands it to input.ts's pure `handleKey`. See
// input.ts's header for the full rationale.

import { getProc } from "../../app-registry.ts";
import { hideWindowGroup } from "../../window-actions.ts";
import { isTextInput } from "../../keyboard.ts";
import { createGame, WORLD_H, WORLD_W } from "./game.ts";
import { createAI } from "./ai.ts";
import { renderFrame, createTheme, renderRadar, type ChopperTheme } from "./render.ts";
import { attachInput, type ChopperInput } from "./input.ts";
import { wrapEl, type Host, type KeySample } from "../../../sdk/platform/dom.ts";
import { asCanvas, type CanvasEl } from "../../../sdk/platform/canvas.ts";
import { createAlerts } from "./alerts.ts";
import * as sound from "./sound.ts";
import { openLobby } from "./lobby.ts";
import {
  hostMatch,
  joinMatch,
  leaveLobby,
  leaveMatch,
  sendState,
  sendInput,
  onState,
  onInput,
  onPeerJoined,
  onPeerLeft,
} from "./net.ts";
import { WINDOW_SEL, type WindowEl } from "../../window-manager/window-el.ts";

const STATE_HZ = 20;

// ── structural slices of the .js game modules (checkJs:false) ──
interface Helicopter {
  side: string;
  x: number;
  vx: number;
  vy: number;
  hp: number;
  fuel: number;
  alive?: boolean;
  ammo: { gun: number; bomb: number; missile: number };
}
interface ChopperGame {
  state: {
    funds: Record<string, number>;
    helicopters: Helicopter[];
    bases: Array<{ side: string; hp: number }>;
    alerts: string[];
    sfx: string[];
    over: string | false | null | undefined;
    hostRematchVote?: boolean;
    joinerRematchVote?: boolean;
  };
  input(side: string, p: unknown): void;
  tick(dt: number): void;
  serialize(): unknown;
  applySnapshot(snap: unknown): void;
  queueOrder(side: string, unit: string | undefined): void;
  launchSmartMissile(side: string): void;
}
interface ChopperAI {
  tick(dt: number): void;
}
// ChopperInput is input.ts's own exported type now (a real .ts module with a
// clean typed return) — no local structural re-declaration/cast needed.
interface ChopperAlerts {
  push(a: string): void;
  tick(now: number): void;
}
const newGame = (opts: { difficulty: string }) => createGame(opts) as unknown as ChopperGame;
const newAI = (game: ChopperGame, diff: string) =>
  createAI(game as never, diff) as unknown as ChopperAI;

// The classic style.css, verbatim (bare selectors — the shadow root is the
// scope). Adopted into the host's root once per root.
const STAGE_CSS = `
.chopper-body {
  display: flex;
  flex-direction: column;
  min-width: 640px;
  min-height: 400px;
}
.chopper-toolbar { gap: 6px; }
.chopper-funds {
  font-family: 'Bitcount Single Ink', 'VT323', monospace;
  font-size: 13px;
  color: rgb(var(--c-fg) / 0.85);
  letter-spacing: 0.06em;
}
.chopper-alert-bar {
  flex: 1;
  overflow: hidden;
  white-space: nowrap;
  font-family: 'VT323', monospace;
  font-size: 13px;
  color: rgb(var(--c-accent) / 0.95);
  text-shadow: 0 0 4px rgb(var(--c-accent) / 0.4);
}
.chopper-radar {
  height: 28px;
  background: rgb(var(--c-fg) / 0.06);
  border-bottom: 1px solid rgb(var(--c-fg) / 0.18);
}
.chopper-radar-canvas {
  display: block;
  width: 100%;
  height: 28px;
}
.chopper-stage {
  position: relative;
  flex: 1;
  overflow: hidden;
  background:
    linear-gradient(
      to bottom,
      rgb(var(--c-accent) / 0.08) 0%,
      rgb(var(--c-fg) / 0.04) 70%,
      rgb(var(--c-fg) / 0.18) 100%
    );
}
.chopper-canvas {
  display: block;
  width: 100%;
  height: 100%;
}
.chopper-statusbar { gap: 12px; }
.chopper-stat {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-family: 'VT323', monospace;
  font-size: 12px;
  color: rgb(var(--c-fg) / 0.7);
  letter-spacing: 0.1em;
}
.chopper-stat-label { font-size: 10px; letter-spacing: 0.18em; }
.chopper-stat-val {
  font-family: 'Bitcount Single Ink', 'VT323', monospace;
  font-size: 13px;
  color: rgb(var(--c-fg) / 0.95);
}
.chopper-bar {
  display: inline-block;
  width: 80px;
  height: 8px;
  background: rgb(var(--c-fg) / 0.12);
  border: 1px solid rgb(var(--c-fg) / 0.3);
  position: relative;
}
.chopper-bar-fill {
  display: block;
  height: 100%;
  width: 100%;
  background: rgb(var(--c-fg) / 0.85);
  transition: width 120ms linear;
}
.chopper-overlay {
  position: absolute;
  inset: 0;
  display: none;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 12px;
  background: rgb(var(--c-bg) / 0.65);
  backdrop-filter: blur(2px);
  font-family: 'VT323', monospace;
  color: rgb(var(--c-fg) / 0.95);
  cursor: var(--cursor-pointer);
  z-index: 5;
}
.chopper-overlay.is-visible { display: flex; }
.chopper-overlay-title { font-size: 56px; letter-spacing: 0.06em; }
.chopper-overlay-sub { font-size: 18px; color: rgb(var(--c-fg) / 0.7); }
.chopper-overlay.is-countdown { cursor: var(--cursor-default); pointer-events: none; }
.chopper-overlay-count { font-size: 120px; letter-spacing: 0.04em; line-height: 1; }
.chopper-overlay-actions { display: flex; gap: 12px; margin-top: 8px; }
.chopper-overlay-btn {
  appearance: none;
  background: rgb(var(--c-bg) / 0.7);
  color: rgb(var(--c-fg) / 0.95);
  border: 1px solid rgb(var(--c-fg) / 0.4);
  padding: 6px 18px;
  font-family: 'VT323', monospace;
  font-size: 22px;
  letter-spacing: 0.1em;
  cursor: var(--cursor-pointer);
}
.chopper-overlay-btn:hover { background: rgb(var(--c-fg) / 0.15); }
.chopper-overlay-btn[data-voted="true"] {
  border-color: rgb(var(--c-fg) / 0.85);
  color: rgb(var(--c-fg) / 0.6);
}
.chopper-overlay-vote {
  font-size: 16px;
  color: rgb(var(--c-fg) / 0.7);
  margin-top: 4px;
  min-height: 1.2em;
}
.chopper-order-panel {
  position: absolute;
  top: 12px; right: 12px;
  width: 220px;
  padding: 8px 10px;
  background: rgb(var(--c-bg) / 0.88);
  border: 1px solid rgb(var(--c-fg) / 0.3);
  font-family: 'VT323', monospace;
  color: rgb(var(--c-fg) / 0.95);
  z-index: 4;
}
.chopper-order-title {
  font-size: 14px;
  letter-spacing: 0.18em;
  text-align: center;
  border-bottom: 1px solid rgb(var(--c-fg) / 0.18);
  padding-bottom: 4px;
  margin-bottom: 6px;
}
.chopper-order-list { display: flex; flex-direction: column; gap: 2px; }
.chopper-order-row {
  display: grid;
  grid-template-columns: 22px 1fr 28px;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  background: transparent;
  border: 1px solid rgb(var(--c-fg) / 0.2);
  color: inherit;
  font-family: inherit;
  font-size: 13px;
  cursor: var(--cursor-pointer);
  text-align: left;
}
.chopper-order-row:hover:not([disabled]) { background: rgb(var(--c-accent) / 0.16); }
.chopper-order-row[disabled] { opacity: 0.4; cursor: var(--cursor-default); }
.chopper-order-row .hk  { color: rgb(var(--c-accent) / 0.9); }
.chopper-order-row .cost { text-align: right; color: rgb(var(--c-fg) / 0.7); }
.chopper-order-hint {
  margin-top: 6px;
  font-size: 11px;
  text-align: center;
  color: rgb(var(--c-fg) / 0.45);
}
.chopper-pause-menu {
  position: absolute;
  inset: 0;
  display: none;
  align-items: center;
  justify-content: center;
  background: rgb(var(--c-bg) / 0.7);
  z-index: 6;
  font-family: 'VT323', monospace;
}
.chopper-pause-menu.is-visible { display: flex; }
.chopper-menu-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 16px 20px;
  background: rgb(var(--c-bg) / 0.95);
  border: 1px solid rgb(var(--c-fg) / 0.3);
  min-width: 260px;
}
.chopper-menu-title {
  font-size: 22px;
  letter-spacing: 0.06em;
  text-align: center;
  margin-bottom: 6px;
  color: rgb(var(--c-accent) / 0.95);
}
.chopper-menu-btn {
  font-family: inherit;
  font-size: 14px;
  padding: 6px 10px;
  background: transparent;
  border: 1px solid rgb(var(--c-fg) / 0.25);
  color: rgb(var(--c-fg) / 0.95);
  cursor: var(--cursor-pointer);
  text-align: left;
}
.chopper-menu-btn:hover { background: rgb(var(--c-accent) / 0.15); }
.chopper-lobby {
  position: absolute;
  inset: 0;
  display: none;
  background: rgb(var(--c-bg) / 0.85);
  align-items: center;
  justify-content: center;
  z-index: 7;
  font-family: 'VT323', monospace;
}
.chopper-lobby.is-visible { display: flex; }
.chopper-lobby-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 20px;
  background: rgb(var(--c-bg) / 0.95);
  border: 1px solid rgb(var(--c-fg) / 0.3);
  min-width: 420px;
}
.chopper-lobby-title {
  font-size: 22px;
  letter-spacing: 0.06em;
  text-align: center;
  color: rgb(var(--c-accent) / 0.95);
}
.chopper-lobby-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.chopper-lobby-col-title {
  font-size: 11px;
  letter-spacing: 0.18em;
  color: rgb(var(--c-fg) / 0.6);
  margin-bottom: 4px;
}
.chopper-lobby-peers,
.chopper-lobby-matches {
  list-style: none;
  margin: 0; padding: 0;
  height: 120px;
  overflow-y: auto;
  border: 1px solid rgb(var(--c-fg) / 0.15);
}
.chopper-lobby-peers li,
.chopper-lobby-matches li {
  padding: 4px 6px;
  font-size: 13px;
  border-bottom: 1px solid rgb(var(--c-fg) / 0.08);
  display: flex;
  justify-content: space-between;
  gap: 6px;
}
.chopper-lobby-matches li button {
  background: transparent;
  border: 1px solid rgb(var(--c-accent) / 0.5);
  color: rgb(var(--c-accent) / 0.95);
  font-family: inherit;
  font-size: 12px;
  padding: 2px 6px;
  cursor: var(--cursor-pointer);
}
.chopper-lobby-actions { display: flex; gap: 6px; justify-content: center; }
.chopper-lobby-status {
  font-size: 12px;
  text-align: center;
  color: rgb(var(--c-fg) / 0.6);
}
`;

const styledRoots = new WeakSet<Node>();
function ensureStyles(rootNode: ShadowRoot | Document | null): void {
  if (!rootNode || styledRoots.has(rootNode)) return;
  styledRoots.add(rootNode);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(STAGE_CSS);
  rootNode.adoptedStyleSheets = [...(rootNode.adoptedStyleSheets || []), sheet];
}

// ── DOM builders ────────────────────────────────────────────────────
function mk(tag: string, className?: string, text?: string): HTMLElement {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text != null) el.textContent = text;
  return el;
}

const ORDER_ROWS: Array<[string, string, string, string]> = [
  // [data-unit, hotkey, label, cost]
  ["infantry", "1", "Infantry", "5"],
  ["engineer", "2", "Engineer", "5"],
  ["missile-van", "3", "Van (radar)", "8"],
  ["tank", "4", "Tank", "4"],
  ["missile-launcher", "5", "Missile Launcher", "3"],
  ["smart-missile", "6", "Smart Missile", "8"],
];

export interface ChopperDriver {
  stop(): void;
}

export function createChopperDriver(hostEl: Host): ChopperDriver {
  const proc = getProc("chopper");
  const body = hostEl.node().raw;
  const rootNode = body.getRootNode() as ShadowRoot | null;
  ensureStyles(rootNode);
  body.className = "chopper-body";
  // The yore-window element: input.js needs win.setKeyHandler; this driver
  // reads --c-fg/--c-accent off it via getComputedStyle and passes them to
  // render.ts's createTheme(fg, accent). It's the shadow host's enclosing
  // window.
  const win = rootNode?.host?.closest<WindowEl>(WINDOW_SEL) ?? null;

  // ── Build the classic template DOM ────────────────────────────────
  const toolbar = mk("yore-toolbar", "chopper-toolbar");
  const newBtn = mk("button", "yore-toolbar-btn") as HTMLButtonElement;
  newBtn.setAttribute("data-act", "new-game");
  newBtn.append("New Game ", mk("span", "px-icon px-chevron-down"));
  const pauseBtn = mk("button", "yore-toolbar-btn", "Pause") as HTMLButtonElement;
  pauseBtn.setAttribute("data-act", "pause");
  pauseBtn.hidden = true;
  const muteBtn = mk("button", "yore-toolbar-btn chopper-mute");
  muteBtn.setAttribute("data-act", "mute");
  muteBtn.setAttribute("data-tooltip", "Mute (M)");
  const spacer1 = mk("span", "spacer");
  const fundsWrap = mk("span", "chopper-funds");
  const fundsEl = mk("span", "chopper-funds-val", "0");
  fundsWrap.append("FUNDS ", fundsEl);
  const alertBarEl = mk("span", "chopper-alert-bar");
  toolbar.append(newBtn, pauseBtn, muteBtn, spacer1, fundsWrap, alertBarEl);

  const radarWrap = mk("div", "chopper-radar");
  const radarCanvas = mk("canvas", "chopper-radar-canvas") as HTMLCanvasElement;
  // transferControlToOffscreen() (inside asCanvas) hands back a GENUINE
  // OffscreenCanvasRenderingContext2D — render.ts/sprites.ts (no-DOM app
  // code) draw through it directly, with no cast at the driver boundary.
  const radarSurface: CanvasEl = asCanvas(wrapEl(radarCanvas));
  radarSurface.setBacking(640, 28);
  radarWrap.append(radarCanvas);

  const stage = mk("div", "chopper-stage");
  const canvas = mk("canvas", "chopper-canvas") as HTMLCanvasElement;
  const canvasSurface: CanvasEl = asCanvas(wrapEl(canvas));
  canvasSurface.setBacking(640, 360);

  const orderPanelEl = mk("div", "chopper-order-panel");
  orderPanelEl.hidden = true;
  orderPanelEl.append(mk("div", "chopper-order-title", "ORDER UNITS"));
  const orderList = mk("div", "chopper-order-list");
  for (const [unit, hk, lbl, cost] of ORDER_ROWS) {
    const row = mk("button", "chopper-order-row") as HTMLButtonElement;
    row.setAttribute("data-unit", unit);
    row.append(mk("span", "hk", hk), mk("span", "lbl", lbl), mk("span", "cost", cost));
    orderList.append(row);
  }
  orderPanelEl.append(orderList, mk("div", "chopper-order-hint", "Tab to close"));

  const menuEl = mk("div", "chopper-pause-menu");
  menuEl.hidden = true;
  const menuCard = mk("div", "chopper-menu-card");
  const menuTitle = mk("div", "chopper-menu-title");
  const resumeBtn = mk("button", "chopper-menu-btn", "Resume") as HTMLButtonElement;
  resumeBtn.setAttribute("data-act", "resume");
  const mkMenuBtn = (act: string, label: string): HTMLButtonElement => {
    const b = mk("button", "chopper-menu-btn", label) as HTMLButtonElement;
    b.setAttribute("data-act", act);
    return b;
  };
  menuCard.append(
    menuTitle,
    resumeBtn,
    mkMenuBtn("new-tutorial", "New Game — Tutorial"),
    mkMenuBtn("new-armor-alley", "New Game — Armor Alley"),
    mkMenuBtn("new-net-battle", "New Game — Net Battle"),
    mkMenuBtn("quit", "Close Window"),
  );
  menuEl.append(menuCard);

  const lobbyEl = mk("div", "chopper-lobby");
  lobbyEl.hidden = true;
  const lobbyCard = mk("div", "chopper-lobby-card");
  lobbyCard.append(mk("div", "chopper-lobby-title", "NET BATTLE LOBBY"));
  const lobbyCols = mk("div", "chopper-lobby-cols");
  const peersCol = mk("div", "chopper-lobby-col");
  const peersUl = mk("ul", "chopper-lobby-peers");
  peersCol.append(mk("div", "chopper-lobby-col-title", "PLAYERS ONLINE"), peersUl);
  const matchesCol = mk("div", "chopper-lobby-col");
  const matchesUl = mk("ul", "chopper-lobby-matches");
  matchesCol.append(mk("div", "chopper-lobby-col-title", "OPEN MATCHES"), matchesUl);
  lobbyCols.append(peersCol, matchesCol);
  const lobbyActions = mk("div", "chopper-lobby-actions");
  const hostBtn = mkMenuBtn("host", "Host a match");
  const leaveBtn = mkMenuBtn("leave", "Back to menu");
  lobbyActions.append(hostBtn, leaveBtn);
  const lobbyStatus = mk("div", "chopper-lobby-status");
  lobbyCard.append(lobbyCols, lobbyActions, lobbyStatus);
  lobbyEl.append(lobbyCard);

  const overlayEl = mk("div", "chopper-overlay");

  stage.append(canvas, orderPanelEl, menuEl, lobbyEl, overlayEl);

  const statusbar = mk("yore-statusbar", "chopper-statusbar yore-selectable");
  const mkBarStat = (label: string, bar: string): { stat: HTMLElement; fill: HTMLElement } => {
    const stat = mk("span", "chopper-stat");
    const barWrap = mk("span", "chopper-bar");
    const fill = mk("span", "chopper-bar-fill");
    fill.setAttribute("data-bar", bar);
    barWrap.append(fill);
    stat.append(mk("span", "chopper-stat-label", label), barWrap);
    return { stat, fill };
  };
  const mkValStat = (
    label: string,
    stat: string,
    initial: string,
  ): { s: HTMLElement; val: HTMLElement } => {
    const s = mk("span", "chopper-stat");
    const val = mk("span", "chopper-stat-val", initial);
    val.setAttribute("data-stat", stat);
    s.append(mk("span", "chopper-stat-label", label), val);
    return { s, val };
  };
  const hpStat = mkBarStat("HP", "hp");
  const fuelStat = mkBarStat("FUEL", "fuel");
  const ammoStat = mkValStat("AMMO", "ammo", "64 / 4 / 2");
  const baseStat = mkValStat("BASE", "base-hp", "1000");
  const statSpacer = mk("span", "spacer");
  statusbar.append(hpStat.stat, fuelStat.stat, ammoStat.s, statSpacer, baseStat.s);

  body.append(toolbar, radarWrap, stage, statusbar);

  // Cached statusbar refs (classic cacheStatusEls).
  const hpBarFill = hpStat.fill;
  const fuelBarFill = fuelStat.fill;
  const ammoEl = ammoStat.val;
  const baseHpEl = baseStat.val;

  // ── State (mirrors classic index.js create() closure) ─────────────
  let ctx: OffscreenCanvasRenderingContext2D | null = canvasSurface.ctx();
  let radarCtx: OffscreenCanvasRenderingContext2D | null = radarSurface.ctx();
  let game: ChopperGame | null = null;
  let ai: ChopperAI | null = null;
  let rafId: number | null = null;
  let lastT = 0;
  const camera = { x: 0, y: 0, w: 640, h: WORLD_H };
  // Backing bitmap size of `canvas`, mirroring what `canvas.width`/`.height`
  // held pre-port — transferControlToOffscreen() pins the element's own
  // attrs, so input.ts's getCanvasSize() reads this instead.
  const canvasSize = { w: 640, h: 360 };
  let theme: ChopperTheme | null = null;
  let input: ChopperInput | null = null;
  let alerts: ChopperAlerts | null = null;
  let paused = false;
  let currentDifficulty = "armor-alley";

  let mp: { role: "host" | "joiner" } | null = null;
  let mpInputOff: (() => void) | null = null;
  let mpStateOff: (() => void) | null = null;
  let mpPeerLeftOff: (() => void) | null = null;
  let lastStateSentMs = 0;
  let gameStartAt = 0;
  let rematchTimeoutId: ReturnType<typeof setTimeout> | null = null;
  let rematchWatchId: ReturnType<typeof setInterval> | null = null;

  // ── Menu / pause ──────────────────────────────────────────────────
  menuEl.addEventListener("click", async (e: MouseEvent) => {
    const act = (e.target as HTMLElement | null)?.closest("button")?.dataset.act;
    if (!act) return;
    if (act === "resume") {
      closeMenu();
      return;
    }
    if (act === "quit") {
      closeMenu();
      hide();
      return;
    }
    if (act.startsWith("new-")) {
      const diff = act.slice(4);
      if (diff === "net-battle") {
        if (mp) endMatch();
        closeMenu();
        const result = await openLobby({
          setVisible(v: boolean) {
            if (v) {
              lobbyEl.classList.add("is-visible");
              lobbyEl.hidden = false;
            } else {
              lobbyEl.classList.remove("is-visible");
              lobbyEl.hidden = true;
            }
          },
          setStatus(text: string) {
            lobbyStatus.textContent = text;
          },
          setPeers(rows: Array<{ name: string; tag: string }>) {
            peersUl.textContent = "";
            for (const row of rows) {
              const li = mk("li", "chopper-lobby-peer");
              const name = mk("span", "chopper-lobby-peer-name", row.name);
              const tag = mk("span", "chopper-lobby-peer-tag", row.tag);
              li.append(name, tag);
              peersUl.append(li);
            }
          },
          setMatches(
            rows: Array<{ matchId: string; label: string }>,
            onJoin: (id: string) => void,
          ) {
            matchesUl.textContent = "";
            for (const row of rows) {
              const li = mk("li", "chopper-lobby-match");
              const label = mk("span", "chopper-lobby-match-label", row.label);
              li.append(label);
              const join = mk("button", undefined, "Join");
              join.addEventListener("click", () => onJoin(row.matchId));
              li.append(join);
              matchesUl.append(li);
            }
          },
          onHost(fn: () => void) {
            hostBtn.addEventListener("click", fn);
          },
          onLeave(fn: () => void) {
            leaveBtn.addEventListener("click", fn);
          },
        });
        if (result.kind === "cancel") {
          leaveLobby();
          openMenu(true);
          return;
        }
        if (result.kind === "host") {
          const m = await hostMatch();
          menuTitle.textContent = `Hosting ${m.matchId} — waiting for opponent…`;
          resumeBtn.hidden = true;
          menuEl.classList.add("is-visible");
          menuEl.hidden = false;
          paused = true;
          const off = onPeerJoined(async () => {
            off();
            menuEl.classList.remove("is-visible");
            menuEl.hidden = true;
            lobbyEl.classList.remove("is-visible");
            lobbyEl.hidden = true;
            paused = false;
            await startMatchGame("host");
          });
          return;
        }
        if (result.kind === "join") {
          await joinMatch(result.matchId);
          lobbyEl.classList.remove("is-visible");
          lobbyEl.hidden = true;
          await startMatchGame("joiner");
          return;
        }
        return;
      }
      closeMenu();
      if (mp) endMatch();
      currentDifficulty = diff;
      if (overlayEl) overlayEl.classList.remove("is-visible");
      game = newGame({ difficulty: diff });
      ai = newAI(game, diff);
    }
  });

  newBtn.addEventListener("click", () => openMenu(true));
  pauseBtn.hidden = false;
  pauseBtn.addEventListener("click", () => togglePause());

  function openMenu(initial = false): void {
    menuTitle.textContent = initial ? "CHOPPER" : "PAUSED";
    resumeBtn.hidden = initial;
    menuEl.classList.add("is-visible");
    menuEl.hidden = false;
    paused = true;
  }
  function closeMenu(): void {
    menuEl.classList.remove("is-visible");
    menuEl.hidden = true;
    paused = false;
  }
  function togglePause(): void {
    if (mp) return;
    if (paused) closeMenu();
    else openMenu(false);
  }
  function setPauseButtonVisibility(): void {
    pauseBtn.hidden = !!mp;
  }

  // ── Mute button ───────────────────────────────────────────────────
  function renderMute(): void {
    const cls = sound.isMuted() ? "px-volume-x" : "px-volume-2";
    muteBtn.replaceChildren(mk("span", `px-icon ${cls}`));
  }
  renderMute();
  muteBtn.addEventListener("click", () => {
    sound.setMuted(!sound.isMuted());
    renderMute();
  });

  // ── Order panel ───────────────────────────────────────────────────
  for (const row of orderPanelEl.querySelectorAll<HTMLButtonElement>(".chopper-order-row")) {
    row.addEventListener("click", () => {
      game!.queueOrder("player", row.dataset.unit);
      refreshOrderPanel();
    });
  }
  function refreshOrderPanel(viewSide = "player"): void {
    const funds = game!.state.funds[viewSide] ?? 0;
    for (const row of orderPanelEl.querySelectorAll<HTMLButtonElement>(".chopper-order-row")) {
      const cost = +row.querySelector(".cost")!.textContent!;
      row.disabled = funds < cost;
    }
  }

  // ── Canvas sizing ─────────────────────────────────────────────────
  function sizeCanvas(): void {
    const r = canvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width));
    const h = Math.max(1, Math.round(r.height));
    // transferControlToOffscreen() pins the element's own width/height —
    // the backing bitmap is resized through the surface, not the attrs.
    canvasSurface.setBacking(w, h);
    canvasSize.w = w;
    canvasSize.h = h;
    camera.w = w;
    camera.h = h * (WORLD_H / 360);
  }
  function sizeRadar(): void {
    const r = radarCanvas.getBoundingClientRect();
    const w = Math.max(1, Math.round(r.width));
    radarSurface.setBacking(w, 28);
  }

  // ── Statusbar ─────────────────────────────────────────────────────
  function updateStatusbar(viewSide = "player"): void {
    const gm = game!;
    const h = gm.state.helicopters.find((x) => x.side === viewSide);
    if (!h) return;
    hpBarFill.style.width = Math.max(0, h.hp / 25) * 100 + "%";
    fuelBarFill.style.width = Math.max(0, h.fuel) * 100 + "%";
    ammoEl.textContent = `${Math.floor(h.ammo.gun)} / ${Math.floor(h.ammo.bomb)} / ${Math.floor(h.ammo.missile)}`;
    const myBase = gm.state.bases.find((b) => b.side === viewSide);
    baseHpEl.textContent = String(Math.max(0, Math.floor(myBase?.hp ?? 0)));
    fundsEl.textContent = String(gm.state.funds[viewSide] ?? 0);
    refreshOrderPanel(viewSide);
  }

  // ── Camera ────────────────────────────────────────────────────────
  function updateCamera(viewSide = "player"): void {
    const heli = game!.state.helicopters.find((h) => h.side === viewSide);
    if (!heli) return;
    let cx = heli.x - camera.w / 2;
    cx = Math.max(0, Math.min(WORLD_W - camera.w, cx));
    camera.x = cx;
  }

  // ── Overlays ──────────────────────────────────────────────────────
  function showGameOverOverlay(won: boolean): void {
    overlayEl.textContent = "";
    overlayEl.append(
      mk("div", "chopper-overlay-title", won ? "VICTORY" : "DEFEAT"),
      mk("div", "chopper-overlay-sub", "Click to play again"),
    );
    overlayEl.classList.add("is-visible");
    overlayEl.addEventListener("click", restart, { once: true });
  }

  function restart(): void {
    overlayEl.classList.remove("is-visible");
    if (mp) {
      endMatch();
      currentDifficulty = "armor-alley";
    }
    game = newGame({ difficulty: currentDifficulty });
    ai = newAI(game, currentDifficulty);
  }

  async function startMatchGame(role: "host" | "joiner"): Promise<void> {
    if (mpInputOff) {
      mpInputOff();
      mpInputOff = null;
    }
    if (mpStateOff) {
      mpStateOff();
      mpStateOff = null;
    }
    if (mpPeerLeftOff) {
      mpPeerLeftOff();
      mpPeerLeftOff = null;
    }
    clearRematchTimers();

    mp = { role };
    setPauseButtonVisibility();
    if (overlayEl) overlayEl.classList.remove("is-visible");
    currentDifficulty = "net-battle";
    game = newGame({ difficulty: "net-battle" });
    ai = null;
    lastStateSentMs = 0;
    if (role === "host") {
      mpInputOff = onInput((p: unknown) => {
        if (!game) return;
        if (p && (p as { rematch?: boolean }).rematch === true) {
          game.state.joinerRematchVote = true;
        } else {
          game.input("enemy", p);
        }
      });
    } else {
      mpStateOff = onState((snap: unknown) => game!.applySnapshot(snap));
    }
    mpPeerLeftOff = onPeerLeft(() => {
      if (!game) return;
      const myView = role === "joiner" ? "enemy" : "player";
      game.state.over = myView;
      game.state.alerts.push("Opponent disconnected");
    });
    runCountdown();
  }

  function runCountdown(): void {
    gameStartAt = performance.now() + 3200;
    if (!overlayEl) return;
    const STEP_MS = 800;
    const steps = ["3", "2", "1", "GO!"];
    overlayEl.classList.add("is-countdown");
    const showStep = (i: number): void => {
      if (i >= steps.length) {
        overlayEl.classList.remove("is-visible");
        overlayEl.classList.remove("is-countdown");
        overlayEl.textContent = "";
        return;
      }
      overlayEl.textContent = "";
      overlayEl.append(mk("div", "chopper-overlay-count", steps[i]));
      overlayEl.classList.add("is-visible");
      setTimeout(() => showStep(i + 1), STEP_MS);
    };
    showStep(0);
  }

  function showMpGameOverOverlay(won: boolean): void {
    if (!overlayEl) return;
    overlayEl.textContent = "";
    overlayEl.classList.remove("is-countdown");
    const title = mk("div", "chopper-overlay-title", won ? "VICTORY" : "DEFEAT");
    const actions = mk("div", "chopper-overlay-actions");
    const rematchBtn = mk("button", "chopper-overlay-btn", "REMATCH") as HTMLButtonElement;
    rematchBtn.dataset.role = "rematch";
    rematchBtn.addEventListener("click", onClickRematch);
    const exitBtn = mk("button", "chopper-overlay-btn", "EXIT") as HTMLButtonElement;
    exitBtn.dataset.role = "exit";
    exitBtn.addEventListener("click", onClickExitMatch);
    actions.append(rematchBtn, exitBtn);
    const voteLine = mk("div", "chopper-overlay-vote");
    overlayEl.append(title, actions, voteLine);
    overlayEl.classList.add("is-visible");
    rematchTimeoutId = setTimeout(() => {
      rematchTimeoutId = null;
      if (rematchWatchId) {
        clearInterval(rematchWatchId);
        rematchWatchId = null;
      }
      const vl = overlayEl.querySelector(".chopper-overlay-vote");
      if (vl) vl.textContent = "Rematch window closed.";
    }, 10000);
    rematchWatchId = setInterval(() => {
      if (!game || !mp) return;
      if (mp.role === "host") {
        if (game.state.hostRematchVote && game.state.joinerRematchVote) {
          clearRematchTimers();
          startMatchGame("host");
        }
      } else {
        if (!game.state.over) {
          clearRematchTimers();
          if (overlayEl) overlayEl.classList.remove("is-visible");
          runCountdown();
        }
      }
    }, 100);
  }

  function clearRematchTimers(): void {
    if (rematchTimeoutId) {
      clearTimeout(rematchTimeoutId);
      rematchTimeoutId = null;
    }
    if (rematchWatchId) {
      clearInterval(rematchWatchId);
      rematchWatchId = null;
    }
  }

  function refreshRematchVoteUI(): void {
    if (!overlayEl || !game || !mp) return;
    const myVote =
      mp.role === "host" ? !!game.state.hostRematchVote : !!game.state.joinerRematchVote;
    const otherVote =
      mp.role === "host" ? !!game.state.joinerRematchVote : !!game.state.hostRematchVote;
    const btn = overlayEl.querySelector<HTMLButtonElement>('[data-role="rematch"]');
    if (btn) {
      btn.dataset.voted = myVote ? "true" : "false";
      btn.disabled = myVote;
    }
    const vl = overlayEl.querySelector(".chopper-overlay-vote");
    if (!vl) return;
    if (!rematchTimeoutId && !rematchWatchId) return;
    if (myVote && otherVote) vl.textContent = "Restarting…";
    else if (myVote) vl.textContent = "Waiting for opponent…";
    else if (otherVote) vl.textContent = "Opponent wants a rematch.";
    else vl.textContent = "";
  }

  function onClickRematch(): void {
    if (!game || !mp) return;
    if (mp.role === "host") {
      game.state.hostRematchVote = true;
    } else {
      game.state.joinerRematchVote = true;
      sendInput({ rematch: true });
    }
  }

  function onClickExitMatch(): void {
    clearRematchTimers();
    if (overlayEl) overlayEl.classList.remove("is-visible");
    endMatch();
    currentDifficulty = "armor-alley";
    game = newGame({ difficulty: currentDifficulty });
    ai = newAI(game, currentDifficulty);
    openMenu(true);
  }

  function endMatch(): void {
    if (mpInputOff) {
      mpInputOff();
      mpInputOff = null;
    }
    if (mpStateOff) {
      mpStateOff();
      mpStateOff = null;
    }
    if (mpPeerLeftOff) {
      mpPeerLeftOff();
      mpPeerLeftOff = null;
    }
    clearRematchTimers();
    leaveMatch();
    mp = null;
    setPauseButtonVisibility();
  }

  function hide(): void {
    if (win) hideWindowGroup(win);
  }

  // ── RAF loop ──────────────────────────────────────────────────────
  function startLoop(): void {
    if (rafId !== null) return;
    lastT = performance.now();
    const tick = (now: number): void => {
      rafId = proc.rAF(tick);
      if (!win || win.classList.contains("minimized")) {
        lastT = now;
        return;
      }
      const dt = Math.min(50, now - lastT);
      lastT = now;
      let inputPacket: {
        aimX: number;
        aimY: number;
        firing: boolean;
        bombing: boolean;
      } | null = null;
      if (input) {
        input.updateWorldAim();
        inputPacket = {
          aimX: input.state.aimX,
          aimY: input.state.aimY,
          firing: input.state.firing,
          bombing: input.state.bombing,
        };
      }
      const counting = now < gameStartAt;
      const gm = game!;
      if (mp) {
        if (mp.role === "host") {
          if (inputPacket && !counting) gm.input("player", inputPacket);
          if (!counting) {
            gm.tick(dt);
            lastStateSentMs += dt;
            if (lastStateSentMs >= 1000 / STATE_HZ) {
              lastStateSentMs = 0;
              sendState(gm.serialize());
            }
          }
        } else {
          if (inputPacket && !counting) sendInput(inputPacket);
        }
      } else {
        if (inputPacket) gm.input("player", inputPacket);
        if (!paused) {
          ai?.tick(dt);
          gm.tick(dt);
        }
      }
      const viewSide = mp?.role === "joiner" ? "enemy" : "player";
      updateCamera(viewSide);
      if (!ctx || !radarCtx || !theme) return;
      // ctx/radarCtx are already the genuine OffscreenCanvasRenderingContext2D
      // that `asCanvas()`'s transferControlToOffscreen() hands back — no cast
      // needed to call into render.ts/sprites.ts (no-DOM app code).
      renderFrame(ctx, gm as never, camera, theme, viewSide);
      renderRadar(radarCtx, gm as never, camera, theme, viewSide);
      updateStatusbar(viewSide);
      if (gm.state.alerts && gm.state.alerts.length) {
        for (const a of gm.state.alerts) alerts!.push(a);
        gm.state.alerts.length = 0;
      }
      alerts!.tick(now);
      const myHeli = gm.state.helicopters.find((h) => h.side === viewSide);
      if (myHeli?.alive) {
        sound.startRotor();
        sound.setRotorIntensity(Math.min(1, Math.hypot(myHeli.vx, myHeli.vy) * 4));
      } else {
        sound.stopRotor();
      }
      if (gm.state.sfx && gm.state.sfx.length) {
        for (const k of gm.state.sfx) {
          const fn = (sound as unknown as Record<string, unknown>)[k];
          if (typeof fn === "function") fn();
        }
        gm.state.sfx.length = 0;
      }
      if (gm.state.over && overlayEl && !overlayEl.classList.contains("is-visible")) {
        const won = gm.state.over === viewSide;
        if (mp) showMpGameOverOverlay(won);
        else showGameOverOverlay(won);
      }
      if (mp && gm.state.over && overlayEl.classList.contains("is-visible")) {
        refreshRematchVoteUI();
      }
    };
    rafId = proc.rAF(tick);
  }

  function stopLoop(): void {
    if (rafId !== null) {
      proc.cancelRAF(rafId);
      rafId = null;
    }
  }

  // ── Boot (classic wireUp tail) ────────────────────────────────────
  alerts = createAlerts(
    (s) => {
      alertBarEl.textContent = s;
    },
    { onPush: () => sound.pip() },
  );
  sizeCanvas();
  sizeRadar();
  const ro = new ResizeObserver(() => {
    sizeCanvas();
    sizeRadar();
  });
  proc.observe(ro);
  ro.observe(canvas);
  ro.observe(radarCanvas);

  game = newGame({ difficulty: currentDifficulty });
  ai = newAI(game, currentDifficulty);
  if (win) {
    const cs = getComputedStyle(win);
    const fg = cs.getPropertyValue("--c-fg").trim() || "230 230 230";
    const accent = cs.getPropertyValue("--c-accent").trim() || "180 180 200";
    theme = createTheme(fg, accent);
  }
  camera.x = 0;
  camera.y = 0;

  input = attachInput(wrapEl(canvas), {
    getCamera: () => camera,
    getCanvasSize: () => ({ cw: canvasSize.w, ch: canvasSize.h }),
    onMissileLaunch: () => game!.launchSmartMissile("player"),
    onOrderToggle: (open: boolean) => {
      orderPanelEl.hidden = !open;
      if (open) refreshOrderPanel();
    },
    onOrderUnit: (id: string) => {
      game!.queueOrder("player", id);
      refreshOrderPanel();
    },
    onPauseToggle: () => togglePause(),
  });

  // Window-activation-scoped keyboard (arbitrated by the WM — only fires
  // while this yore-window is active), same as every other app's keyboard
  // input. `input.handleKey` is pure decision logic over a `KeySample`; this
  // is just the DOM-typed → typed-sample conversion at the boundary (see
  // input.ts's header for why that conversion can't live in input.ts
  // itself). `isTextInput` mirrors the classic `onKeyDown`'s early bail —
  // chopper's window has no text field, so it's always false here, but the
  // guard stays for parity/defense.
  win?.setKeyHandler?.(
    (e): boolean =>
      !isTextInput(e) &&
      (input?.handleKey({
        kind: "down",
        key: e.key,
        code: e.code,
        keyCode: e.keyCode,
        location: e.location,
        repeat: e.repeat,
        shift: e.shiftKey,
        alt: e.altKey,
        ctrl: e.ctrlKey,
        meta: e.metaKey,
        inText: isTextInput(e),
        composing: e.isComposing,
        preventDefault: () => e.preventDefault(),
        consume: () => e.preventDefault(),
      } satisfies KeySample) ??
        false),
  );

  openMenu(true);

  proc.registerTeardown(() => sound.stopRotor());
  proc.registerTeardown(() => {
    if (mp) {
      leaveMatch();
      leaveLobby();
    }
  });
  proc.registerTeardown(() => {
    if (input) {
      input.teardown();
      input = null;
    }
  });

  startLoop();

  return {
    stop(): void {
      stopLoop();
      sound.stopRotor();
      if (input) {
        input.teardown();
        input = null;
      }
      if (mp) endMatch();
      game = null;
      ai = null;
      ctx = null;
      radarCtx = null;
    },
  };
}
