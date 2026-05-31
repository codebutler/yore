// DOOM — chocolate-doom (cloudflare/doom-wasm) running in a single
// cb-window. engine.js owns the wasm; net.js owns Trystero + the
// WebSocket polyfill; this module owns the window + the mode-picker
// state machine that overlays the canvas until a mode boots.
//
// The picker has three steps, all inside the same window:
//   1. root    — Single Player / Multi Player buttons
//   2. mp      — Host Game / Join Game / Back
//   3. join    — live match list (populated via Trystero) / Back
//
// Network connection ONLY happens when the user clicks Host Game or
// Join Game (or enters the join sub-screen, which begins scanning).
// Single-player never touches the network.

import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { isMobile } from "../../mobile.js";
import { loadTemplate } from "../../template-loader.js";
import * as net from "./net.js";

// Body content styles, adopted into the window's shadow root by mountWindow
// (manifest `styles`) — the window is isolated. Inlined from the former
// js/apps/doom/style.css; the file was deleted in the Phase 2 sweep.
// The mode picker lives in an overlay placeholder inside the same window;
// there is no separate lobby cb-window.
const APP_CSS = `
/* Strip default padding from cb-body so the canvas + placeholder fill
   the full window. (No-op against the chrome default but keeps the
   intent explicit; the rule is scoped to this window's shadow host.) */
:host { padding: 0; }

/* Stage centers a pixel-perfect 640×480 canvas. We do NOT let CSS
   scale the canvas — DOOM is launched with -2 + aspect_ratio_correct
   so SDL creates a 640×480 window. !important beats SDL2's inline
   style.width/height writes. */
.doom-stage {
  position: relative;
  overflow: hidden;
  background: #000;
  width: 640px;
  height: 480px;
  display: flex;
  align-items: center;
  justify-content: center;
}
.doom-canvas {
  display: block;
  width: 640px !important;
  height: 480px !important;
  image-rendering: pixelated;
  image-rendering: crisp-edges;
  background: #000;
  outline: 0;
}

/* Placeholder visibility:
   - engine ready  → all placeholders hidden, canvas visible
   - vendor missing → "empty" placeholder shown
   - vendor present, no mode picked → "pick" placeholder shown */
.doom-stage[data-engine="ready"] .doom-placeholder { display: none; }
.doom-stage:not([data-engine="ready"]) .doom-canvas { visibility: hidden; }
.doom-stage:not([data-engine="ready"]) .doom-placeholder[data-state="empty"] { display: flex; }
.doom-stage:not([data-engine="ready"]) .doom-placeholder[data-state="pick"]  { display: none; }
.doom-stage[data-mode="pick"]:not([data-engine="ready"]) .doom-placeholder[data-state="empty"] { display: none; }
.doom-stage[data-mode="pick"]:not([data-engine="ready"]) .doom-placeholder[data-state="pick"]  { display: flex; }

.doom-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 6px;
  text-align: center;
  padding: 24px;
  background:
    radial-gradient(ellipse at center, rgb(80 8 8 / 0.45), rgb(0 0 0 / 0.85) 60%),
    #050000;
  color: #eee;
  font-family: 'VT323', monospace;
}
.doom-placeholder-title {
  font-family: 'Workbench', monospace;
  font-size: 42px;
  letter-spacing: 0.18em;
  color: #d83b2c;
  text-shadow: 0 2px 0 rgb(0 0 0 / 0.7);
}
.doom-placeholder-line { font-size: 16px; opacity: 0.85; }
.doom-placeholder-line.doom-placeholder-hint { opacity: 0.6; font-size: 14px; }
.doom-placeholder code {
  font-family: 'Geist Mono', monospace;
  font-size: 12px;
  padding: 1px 4px;
  background: rgb(255 255 255 / 0.08);
  border-radius: 2px;
}

/* ── Mode picker state machine ──────────────────────────────────── */

.doom-modes-buttons {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-top: 18px;
  min-width: 220px;
}
/* Show only the section matching the current data-modes-state. */
.doom-modes[data-modes-state="root"] [data-when]:not([data-when="root"]) { display: none; }
.doom-modes[data-modes-state="mp"]   [data-when]:not([data-when="mp"])   { display: none; }
.doom-modes[data-modes-state="join"] [data-when]:not([data-when="join"]) { display: none; }

.doom-modes-label {
  font-family: 'Geist Mono', monospace;
  font-size: 11px;
  letter-spacing: 0.1em;
  opacity: 0.7;
  text-align: center;
}
.doom-modes-label[data-status="online"]  { color: #79c46a; opacity: 1; }
.doom-modes-label[data-status="error"]   { color: #d83b2c; }

.doom-modes-matches {
  list-style: none;
  margin: 0;
  padding: 0;
  max-height: 160px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 260px;
  border: 1px solid rgb(216 59 44 / 0.4);
  background: rgb(0 0 0 / 0.4);
}
.doom-modes-matches li {
  padding: 4px 8px;
  cursor: var(--cursor-pointer);
  text-align: left;
}
.doom-modes-matches li:hover:not(.doom-modes-empty) {
  background: rgb(216 59 44 / 0.25);
}
.doom-modes-empty {
  opacity: 0.5;
  font-style: italic;
  cursor: var(--cursor-default) !important;
  text-align: center !important;
}

/* Buttons */
.doom-btn {
  font-family: 'VT323', monospace;
  font-size: 15px;
  padding: 9px 14px;
  background: rgb(216 59 44 / 0.18);
  border: 1px solid rgb(216 59 44 / 0.55);
  color: #eee;
  cursor: var(--cursor-pointer);
  letter-spacing: 0.05em;
  text-align: center;
}
.doom-btn:hover:not(:disabled) { background: rgb(216 59 44 / 0.32); }
.doom-btn:disabled { opacity: 0.4; cursor: var(--cursor-not-allowed); }
.doom-btn--primary { background: rgb(216 59 44 / 0.35); font-weight: 600; }
.doom-btn--primary:hover:not(:disabled) { background: rgb(216 59 44 / 0.55); }
.doom-btn--secondary {
  background: transparent;
  border-color: rgb(255 255 255 / 0.25);
  opacity: 0.75;
}
.doom-btn--secondary:hover:not(:disabled) {
  background: rgb(255 255 255 / 0.08);
  opacity: 1;
}
`;

const styleSheet = new CSSStyleSheet();
styleSheet.replaceSync(APP_CSS);

function doomWin() {
  return document.querySelector('cb-window[app="doom"]');
}

// Content root for a doom window — the shadow root on isolated windows.
// All body queries (canvas, stage, picker, match list) go through this;
// the window element itself only holds chrome.
function doomRoot() {
  const w = doomWin();
  return w ? /** @type {any} */ (w).$root : null;
}

export function isVisible() {
  const w = doomWin();
  return !!(w && !w.classList.contains("minimized"));
}

let mountPromise = null;
function ensureMounted() {
  if (!mountPromise) mountPromise = mount();
  return mountPromise;
}

// Mode lock — first caller wins. Subsequent attempts warn and no-op
// because the wasm can't be re-instantiated in place. Reset by quit().
let bootMode = null; // 'sp' | 'host' | 'join'
let bootStarted = false;

// Match-list polling state. Active only while the user is on the
// "join" sub-screen of the picker. nullified when leaving the screen.
let joinScanStop = null;

export async function show() {
  await ensureMounted();
  showWindowGroup(doomWin());
  const stage = doomRoot()?.querySelector(".doom-stage");
  if (stage && !bootStarted) stage.setAttribute("data-mode", "pick");
}

export function hide() {
  const w = doomWin();
  if (w) hideWindowGroup(w);
}

export async function onQuit() {
  // Registry's close-tracker fires this when the last DOOM window has
  // gone away. Tear down the wasm cleanly and reset every module-local
  // flag so the next show() starts from a clean slate (mode picker
  // re-shows, fresh wasm, etc.) without needing a page reload.
  stopJoinScan();
  try {
    const { shutdownEngine } = await import("./engine.js");
    shutdownEngine();
  } catch (e) {
    console.warn("[doom] quit teardown failed:", e);
  }
  await net.leaveLobby?.();
  await net.leaveMatch?.();
  net.uninstallPolyfill?.();
  // Physically evict any leftover doom cb-windows. The registry parks
  // closed windows in DOM as zombies (data-closed=1); without this the
  // next launch's show() would find a zombie and un-close it instead
  // of letting mount() create a fresh window.
  for (const w of document.querySelectorAll('cb-window[app="doom"]')) {
    w.remove();
  }
  mountPromise = null;
  bootMode = null;
  bootStarted = false;
}

// ── Netplay entry points ───────────────────────────────────────────────

export async function hostMatch(matchId = randomMatchId()) {
  if (bootStarted) {
    console.warn("[doom] hostMatch: engine already booted as", bootMode);
    return null;
  }
  const m = await net.hostMatch(matchId);
  await ensureMounted();
  showWindowGroup(doomWin());
  await bootEngineWhenReady("host");
  return m;
}

export async function joinMatch(matchId, routerPubkey) {
  if (bootStarted) {
    console.warn("[doom] joinMatch: engine already booted as", bootMode);
    return null;
  }
  if (!matchId) throw new Error("joinMatch: matchId required");
  const m = await net.joinMatch(matchId, routerPubkey);
  await ensureMounted();
  showWindowGroup(doomWin());
  await bootEngineWhenReady("join");
  return m;
}

export async function singlePlayer() {
  if (bootStarted) {
    console.warn("[doom] singlePlayer: engine already booted as", bootMode);
    return;
  }
  await bootEngineWhenReady("sp");
}

function randomMatchId() {
  return Math.random().toString(36).slice(2, 10);
}

// Dev hooks — useful for devtools testing without going through the UI.
if (typeof window !== "undefined") {
  window.doomHost = (matchId) => hostMatch(matchId);
  window.doomJoin = (matchId, routerPubkey) => joinMatch(matchId, routerPubkey);

  // Render-bug testing harness. Resets DOOM state then re-boots with a
  // named config. Compare:
  //
  //   await doomTry('sp')                    // single-player, default
  //   await doomTry('sp-software')           // single-player, SDL software renderer
  //   await doomTry('sp-integer')            // single-player, SDL_RenderSetIntegerScale on
  //   await doomTry('mp-host')               // multiplayer host, -server -wss
  //   await doomTry('mp-host-software')      // ditto + software renderer
  //   await doomTry('mp-host-integer')       // ditto + integer scaling
  //   await doomTry('mp-host-no-aspect')     // ditto without aspect_ratio_correct
  //   await doomTry('solo-net')              // -solo-net flag, no real netcode
  //
  // After each call, watch the wasm console output (Module.print logs
  // go through console.log with "[doom]" prefix) and the rendered
  // canvas. To restart, call `await doomTry(...)` again — quit fully
  // tears down so the next boot is fresh.
  window.doomTry = async (name) => {
    const recipes = {
      sp: { args: [], cfg: "aspect_ratio_correct  1\n" },
      "sp-software": { args: [], cfg: "aspect_ratio_correct  1\nforce_software_renderer 1\n" },
      "sp-integer": { args: [], cfg: "aspect_ratio_correct  1\ninteger_scaling 1\n" },
      "sp-no-aspect": { args: [], cfg: "" },
      "sp-screenblocks-11": { args: [], cfg: "aspect_ratio_correct  1\nscreenblocks 11\n" },
      // Exact upstream match — no -2, no aspect_ratio_correct, no
      // canvas attrs. Resizes the cb-window + canvas to 800×600 like
      // the cloudflare demo. If THIS works cleanly and the others
      // don't, the bug is layout-sensitive (OOB landing in different
      // memory depending on texture sizes).
      "sp-upstream": { args: ["MATCH_UPSTREAM_CANVAS"], cfg: "" },
      "mp-host": { args: ["-server", "-wss", "ws://router/"], cfg: "aspect_ratio_correct  1\n" },
      "mp-host-software": {
        args: ["-server", "-wss", "ws://router/"],
        cfg: "aspect_ratio_correct  1\nforce_software_renderer 1\n",
      },
      "mp-host-integer": {
        args: ["-server", "-wss", "ws://router/"],
        cfg: "aspect_ratio_correct  1\ninteger_scaling 1\n",
      },
      "mp-host-no-aspect": { args: ["-server", "-wss", "ws://router/"], cfg: "" },
      "solo-net": { args: ["-solo-net"], cfg: "aspect_ratio_correct  1\n" },
    };
    const r = recipes[name];
    if (!r) {
      console.warn("[doomTry] unknown recipe:", name, "— pick one of:", Object.keys(recipes));
      return;
    }
    // Tear down anything live first so we boot fresh.
    await onQuit();
    window.DOOM_CFG_OVERRIDE = r.cfg;
    // Re-mount + boot directly, skipping the picker.
    await ensureMounted();
    showWindowGroup(doomWin());
    const stage = /** @type {HTMLElement | null} */ (doomRoot()?.querySelector(".doom-stage"));
    const canvas = /** @type {HTMLCanvasElement | null} */ (
      doomRoot()?.querySelector(".doom-canvas")
    );
    if (!stage || !canvas) return;
    // Special-case the upstream recipe: resize the window and canvas to
    // 800×600 (matching cloudflare's demo), strip the canvas attrs so
    // SDL can re-size the backing buffer freely.
    let extraArgs = r.args;
    if (extraArgs.includes("MATCH_UPSTREAM_CANVAS")) {
      extraArgs = extraArgs.filter((a) => a !== "MATCH_UPSTREAM_CANVAS");
      const win = /** @type {HTMLElement} */ (doomWin());
      win.style.width = "802px";
      win.style.height = "622px";
      stage.style.width = "800px";
      stage.style.height = "600px";
      canvas.removeAttribute("width");
      canvas.removeAttribute("height");
      canvas.style.setProperty("width", "800px", "important");
      canvas.style.setProperty("height", "600px", "important");
    }
    const { bootEngine } = await import("./engine.js");
    bootStarted = true;
    bootMode = "try:" + name;
    await bootEngine({ canvas, stage, extraArgs });
    stage.setAttribute("data-engine", "ready");
    canvas.focus();
    console.log("[doomTry] booted recipe:", name);
  };
}

// ── Mount + picker state machine ───────────────────────────────────────

async function mount() {
  const win = await mountWindow({
    app: "doom",
    title: "DOOM",
    minWidth: 420,
    minHeight: 340,
    isolated: true,
    styles: [styleSheet],
    body: () => loadTemplate("js/apps/doom/template.html", "tpl-doom"),
  });
  // DOOM launches with `-2` + aspect-correction → 640×480 SDL window.
  // cb-window math: 640 (canvas) + 1px (left) + 1px (right) = 642 wide;
  // 480 (canvas) + 20px (titlebar) + 1px (top) + 1px (cb-body bottom) =
  // 502 tall. Content area lands at exactly 640×480 with zero slack.
  // On mobile the auto-maximize already filled the viewport; let DOOM
  // scale to whatever it gets (the canvas inside will fit).
  if (!isMobile()) {
    win.style.width = "642px";
    win.style.height = "502px";
  }

  // Listen on the content root so clicks on shadow-internal picker buttons
  // aren't retargeted to the cb-body host (which would defeat `closest`).
  const root = /** @type {any} */ (win.$root);
  root.addEventListener("click", (e) => {
    const target = /** @type {HTMLElement} */ (e.target);
    const btn = /** @type {HTMLButtonElement | null} */ (target.closest(".doom-btn"));
    if (btn && !btn.disabled) return onPickerButton(win, btn.dataset.action);
    const matchLi = /** @type {HTMLElement | null} */ (
      target.closest(".doom-modes-matches li:not(.doom-modes-empty)")
    );
    if (matchLi) return onJoinPick(win, matchLi);
  });
  return win;
}

function setModesState(win, modesState) {
  const root = /** @type {any} */ (win).$root;
  root.querySelector(".doom-modes")?.setAttribute("data-modes-state", modesState);
}

async function onPickerButton(win, action) {
  switch (action) {
    case "sp":
      return singlePlayer();
    case "mp-menu": {
      setModesState(win, "mp");
      // Pre-warm the lobby connection as soon as the user opts into
      // MP. Trystero needs ~15s/peer for tracker handshakes + WebRTC;
      // doing it now instead of waiting for Host/Join click means the
      // first matchAnnounce can land on the other side immediately.
      // Soft-fired: failures log but don't block the UI.
      net.joinLobby?.()?.catch((err) => {
        console.warn("[doom] lobby pre-warm failed:", err);
      });
      return;
    }
    case "back-root":
      return setModesState(win, "root");
    case "host":
      return hostMatch();
    case "join-menu": {
      setModesState(win, "join");
      startJoinScan(win);
      return;
    }
    case "back-mp": {
      stopJoinScan();
      setModesState(win, "mp");
      return;
    }
  }
}

async function onJoinPick(win, li) {
  const matchId = li.dataset.matchId;
  const hostPub = li.dataset.hostPubkey || null;
  if (!matchId) return;
  stopJoinScan();
  await joinMatch(matchId, hostPub);
}

// Begin live-listing matches while the user is on the join sub-screen.
// The user can Back out (stopJoinScan) without ever joining anything.
async function startJoinScan(win) {
  stopJoinScan();
  const root = /** @type {any} */ (win).$root;
  const status = root.querySelector('.doom-modes [data-when="join"] .doom-modes-label');
  const matchesUl = root.querySelector('.doom-modes [data-when="join"] .doom-modes-matches');
  if (!status || !matchesUl) return;

  status.textContent = "Connecting…";
  status.setAttribute("data-status", "connecting");

  let lobbyState;
  try {
    lobbyState = await net.joinLobby();
  } catch (err) {
    status.textContent = "Offline (" + (err?.code || err?.message || "error") + ")";
    status.setAttribute("data-status", "error");
    return;
  }

  status.textContent = "Online — scanning for matches";
  status.setAttribute("data-status", "online");

  let lastKey = "";
  let alive = true;
  joinScanStop = () => {
    alive = false;
  };
  const tick = () => {
    if (!alive || !doomWin()?.isConnected) return;
    const matches = lobbyState ? [...lobbyState.matches.values()] : [];
    const key = matches.map((m) => m.matchId + ":" + m.hostPeerId).join("|");
    if (key !== lastKey) {
      lastKey = key;
      renderMatches(matchesUl, matches);
    }
    setTimeout(tick, 500);
  };
  tick();
}

function stopJoinScan() {
  if (joinScanStop) {
    joinScanStop();
    joinScanStop = null;
  }
}

function renderMatches(ul, matches) {
  ul.replaceChildren();
  if (matches.length === 0) {
    const empty = document.createElement("li");
    empty.className = "doom-modes-empty";
    empty.textContent = "No matches yet…";
    ul.appendChild(empty);
    return;
  }
  for (const m of matches) {
    const li = document.createElement("li");
    li.dataset.matchId = m.matchId;
    if (m.hostPubkey) li.dataset.hostPubkey = m.hostPubkey;
    li.textContent = m.label || "match " + m.matchId;
    if (m.currentPlayers != null) {
      li.textContent += "  (" + m.currentPlayers + (m.maxPlayers ? "/" + m.maxPlayers : "") + ")";
    }
    ul.appendChild(li);
  }
}

async function bootEngineWhenReady(mode) {
  if (bootStarted) return;
  bootStarted = true;
  bootMode = mode;
  stopJoinScan();

  await ensureMounted();
  const root = doomRoot();
  const stage = /** @type {HTMLElement | null} */ (root?.querySelector(".doom-stage"));
  const canvas = /** @type {HTMLCanvasElement | null} */ (root?.querySelector(".doom-canvas"));
  if (!stage || !canvas) {
    bootStarted = false;
    bootMode = null;
    return;
  }

  let probe;
  try {
    probe = await fetch("vendor/doom/doom.wasm", { method: "HEAD" });
  } catch {
    bootStarted = false;
    bootMode = null;
    return;
  }
  if (!probe.ok) {
    bootStarted = false;
    bootMode = null;
    return;
  }

  // Mode → chocolate-doom args. The -wss URL is a stub; net.js' polyfill
  // intercepts WebSocket construction so the actual URL is meaningless.
  let extraArgs = [];
  if (mode === "host") extraArgs = ["-server", "-wss", "ws://router/"];
  if (mode === "join") extraArgs = ["-connect", "1", "-wss", "ws://router/"];

  const { bootEngine } = await import("./engine.js");
  await bootEngine({ canvas, stage, extraArgs });
  stage.setAttribute("data-engine", "ready");
  // The picker button that fired this still owns focus from the click
  // event. Once boot is done + the placeholder hides, deliberately pull
  // focus to the canvas so SDL2 sees the very next keydown.
  queueMicrotask(() => canvas.focus({ preventScroll: true }));
}
