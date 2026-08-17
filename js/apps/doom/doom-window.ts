// doom-window.ts — the driver for DOOM. The toolkit view (view.ts) builds
// the black stage host and hands it here via `.hostEl()`; this file owns the
// mode-picker overlay (Single Player / Multi Player / Host / Join / match
// list) and the netplay state machine + boot/teardown lifecycle. The
// irreducibly-DOM half — the SDL `<canvas>` (id MUST be "canvas": the
// off-thread PROXY_TO_PTHREAD build resolves the pthread-owned
// OffscreenCanvas by that id), specialHTMLTargets/getElementById wiring,
// the boot-time focus grab + refocus guard, and the glue teardown
// choreography — lives in `sdk/platform/engine-host.ts` (`EngineHost`),
// which this file drives through its typed, DOM-free surface only.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. It builds its own stage/picker markup with
// native DOM construction (never `wrapUnknown`) — mounting the
// built stage into the opaque `.hostEl()` handout goes through `Host.mount`).
// engine.ts (wasm boot/teardown state machine, also DOM-free now) is
// imported for its real types; net.js (Trystero + WebSocket polyfill) and
// buzz-bridge.js stay `.js`/`.ts` program modules.
//
// The picker has three steps (root → mp → join). Network connection only
// fires when the user clicks Host/Join (or enters the join sub-screen,
// which begins scanning). Single-player never touches the network.

import { alertDialog } from "../../dialog.ts";
import { acquireSlot, releaseSlot, EngineBusyError } from "../../emscripten-slot.ts";
import {
  setDevHook,
  type Host,
  adoptElementWhenRooted,
  onElementDelegated,
} from "../../../sdk/platform/dom.ts";
import { createEngineHost } from "../../../sdk/platform/engine-host.ts";
import * as net from "./net.ts";

// One lobby match row (net.js is checkJs:false — typed at the seam).
interface LobbyMatch {
  matchId: string;
  hostPeerId?: string;
  hostPubkey?: string;
  label?: string;
  currentPlayers?: number | null;
  maxPlayers?: number | null;
}

// The classic style.css, verbatim (bare selectors — the shadow is the scope).
const STAGE_CSS = `
yore-body { padding: 0; }
.doom-stage {
  position: relative; overflow: hidden; background: #000;
  width: 640px; height: 480px; display: flex; align-items: center; justify-content: center;
}
.doom-canvas {
  display: block; width: 640px !important; height: 480px !important;
  image-rendering: pixelated; image-rendering: crisp-edges; background: #000; outline: 0;
}
.doom-stage[data-engine="ready"] .doom-placeholder { display: none; }
.doom-stage:not([data-engine="ready"]) .doom-canvas { visibility: hidden; }
.doom-stage:not([data-engine="ready"]) .doom-placeholder[data-state="empty"] { display: flex; }
.doom-stage:not([data-engine="ready"]) .doom-placeholder[data-state="pick"]  { display: none; }
.doom-stage[data-mode="pick"]:not([data-engine="ready"]) .doom-placeholder[data-state="empty"] { display: none; }
.doom-stage[data-mode="pick"]:not([data-engine="ready"]) .doom-placeholder[data-state="pick"]  { display: flex; }
.doom-placeholder {
  position: absolute; inset: 0; display: flex; flex-direction: column;
  align-items: center; justify-content: center; gap: 6px; text-align: center; padding: 24px;
  background: radial-gradient(ellipse at center, rgb(80 8 8 / 0.45), rgb(0 0 0 / 0.85) 60%), #050000;
  color: #eee; font-family: 'VT323', monospace;
}
.doom-placeholder-title {
  font-family: 'Workbench', monospace; font-size: 42px; letter-spacing: 0.18em;
  color: #d83b2c; text-shadow: 0 2px 0 rgb(0 0 0 / 0.7);
}
.doom-placeholder-line { font-size: 16px; opacity: 0.85; }
.doom-placeholder-line.doom-placeholder-hint { opacity: 0.6; font-size: 14px; }
.doom-placeholder code {
  font-family: 'Geist Mono', monospace; font-size: 12px; padding: 1px 4px;
  background: rgb(255 255 255 / 0.08); border-radius: 2px;
}
.doom-modes-buttons {
  display: flex; flex-direction: column; gap: 10px; margin-top: 18px; min-width: 220px;
}
.doom-modes[data-modes-state="root"] [data-when]:not([data-when="root"]) { display: none; }
.doom-modes[data-modes-state="mp"]   [data-when]:not([data-when="mp"])   { display: none; }
.doom-modes[data-modes-state="join"] [data-when]:not([data-when="join"]) { display: none; }
.doom-modes-label {
  font-family: 'Geist Mono', monospace; font-size: 11px; letter-spacing: 0.1em;
  opacity: 0.7; text-align: center;
}
.doom-modes-label[data-status="online"]  { color: #79c46a; opacity: 1; }
.doom-modes-label[data-status="error"]   { color: #d83b2c; }
.doom-modes-matches {
  list-style: none; margin: 0; padding: 0; max-height: 160px; overflow-y: auto;
  display: flex; flex-direction: column; gap: 2px; min-width: 260px;
  border: 1px solid rgb(216 59 44 / 0.4); background: rgb(0 0 0 / 0.4);
}
.doom-modes-matches li { padding: 4px 8px; cursor: var(--cursor-pointer); text-align: left; }
.doom-modes-matches li:hover:not(.doom-modes-empty) { background: rgb(216 59 44 / 0.25); }
.doom-modes-empty {
  opacity: 0.5; font-style: italic; cursor: var(--cursor-default) !important; text-align: center !important;
}
.doom-btn {
  font-family: 'VT323', monospace; font-size: 15px; padding: 9px 14px;
  background: rgb(216 59 44 / 0.18); border: 1px solid rgb(216 59 44 / 0.55);
  color: #eee; cursor: var(--cursor-pointer); letter-spacing: 0.05em; text-align: center;
}
.doom-btn:hover:not(:disabled) { background: rgb(216 59 44 / 0.32); }
.doom-btn:disabled { opacity: 0.4; cursor: var(--cursor-not-allowed); }
.doom-btn--primary { background: rgb(216 59 44 / 0.35); font-weight: 600; }
.doom-btn--primary:hover:not(:disabled) { background: rgb(216 59 44 / 0.55); }
.doom-btn--secondary { background: transparent; border-color: rgb(255 255 255 / 0.25); opacity: 0.75; }
.doom-btn--secondary:hover:not(:disabled) { background: rgb(255 255 255 / 0.08); opacity: 1; }`;

export interface DoomDriver {
  /** Re-show: reveal the mode picker (no-op if an engine is already booted). */
  showPicker(): void;
  teardown(): Promise<void>;
}

export function createDoomDriver(hostEl: Host): DoomDriver {
  // Build the stage structure. STAGE_CSS is adopted onto the stage box
  // itself (adoptWhenRooted retries until it lands in a real root — the
  // stage isn't mounted yet at this point); no buttons are ever disabled in
  // this UI (see the click-delegation comment below), so there's no
  // observable difference from adopting off the (opaque) top-level host.
  const stage = document.createElement("div");
  stage.classList.add("doom-stage");
  adoptElementWhenRooted(stage, STAGE_CSS);

  // Engine host: owns the <canvas> element, its specialHTMLTargets/
  // getElementById wiring, the boot-time focus grab + refocus guard, and
  // the full glue teardown choreography. "attr-driven" sizing: DOOM's
  // patched off-thread glue no-ops SDL's resize callback entirely, so the
  // 640×480 canvas is fixed for the window's lifetime (see
  // sdk/platform/engine-host.ts's EngineSizingMode doc + the sdl-emscripten
  // rules doc's "Browser-window coupling" section).
  const host = createEngineHost({
    canvasId: "canvas",
    sizing: "attr-driven",
    attach: stage,
    size: { width: 640, height: 480 },
    tabIndex: -1,
    // The original stage markup carried oncontextmenu="event.preventDefault()"
    // — without it, right-click over the engine canvas pops the browser menu.
    contextMenu: "suppress",
  });
  host.canvasEl().classList.add("doom-canvas");

  // Placeholder (empty state)
  const placeholderEmpty = document.createElement("div");
  placeholderEmpty.classList.add("doom-placeholder");
  placeholderEmpty.dataset["state"] = "empty";
  const titleEmpty = document.createElement("div");
  titleEmpty.classList.add("doom-placeholder-title");
  titleEmpty.textContent = "DOOM";
  const lineEmpty = document.createElement("div");
  lineEmpty.classList.add("doom-placeholder-line");
  lineEmpty.textContent = "Engine artifacts not vendored.";
  const hintEmpty = document.createElement("div");
  hintEmpty.classList.add("doom-placeholder-line");
  hintEmpty.classList.add("doom-placeholder-hint");
  const codeEmpty = document.createElement("code");
  codeEmpty.textContent = "vendor/doom/README.md";
  hintEmpty.textContent = "See ";
  hintEmpty.append(codeEmpty);
  placeholderEmpty.append(titleEmpty);
  placeholderEmpty.append(lineEmpty);
  placeholderEmpty.append(hintEmpty);
  stage.append(placeholderEmpty);

  // Modes placeholder
  const modesPlaceholder = document.createElement("div");
  modesPlaceholder.classList.add("doom-placeholder");
  modesPlaceholder.classList.add("doom-modes");
  modesPlaceholder.dataset["state"] = "pick";
  modesPlaceholder.dataset["modesState"] = "root";

  const titleModes = document.createElement("div");
  titleModes.classList.add("doom-placeholder-title");
  titleModes.textContent = "DOOM";
  modesPlaceholder.append(titleModes);

  // Root mode buttons
  const rootButtons = document.createElement("div");
  rootButtons.classList.add("doom-modes-buttons");
  rootButtons.dataset["when"] = "root";
  const spBtn = document.createElement("button");
  spBtn.classList.add("doom-btn");
  spBtn.classList.add("doom-btn--primary");
  spBtn.dataset["action"] = "sp";
  spBtn.textContent = "Single Player";
  const mpBtn = document.createElement("button");
  mpBtn.classList.add("doom-btn");
  mpBtn.dataset["action"] = "mp-menu";
  mpBtn.textContent = "Multi Player";
  rootButtons.append(spBtn);
  rootButtons.append(mpBtn);
  modesPlaceholder.append(rootButtons);

  // MP mode buttons
  const mpButtons = document.createElement("div");
  mpButtons.classList.add("doom-modes-buttons");
  mpButtons.dataset["when"] = "mp";
  const hostBtn = document.createElement("button");
  hostBtn.classList.add("doom-btn");
  hostBtn.classList.add("doom-btn--primary");
  hostBtn.dataset["action"] = "host";
  hostBtn.textContent = "Host Game";
  const joinMenuBtn = document.createElement("button");
  joinMenuBtn.classList.add("doom-btn");
  joinMenuBtn.dataset["action"] = "join-menu";
  joinMenuBtn.textContent = "Join Game";
  const backRootBtn = document.createElement("button");
  backRootBtn.classList.add("doom-btn");
  backRootBtn.classList.add("doom-btn--secondary");
  backRootBtn.dataset["action"] = "back-root";
  backRootBtn.textContent = "Back";
  mpButtons.append(hostBtn);
  mpButtons.append(joinMenuBtn);
  mpButtons.append(backRootBtn);
  modesPlaceholder.append(mpButtons);

  // Join mode buttons
  const joinButtons = document.createElement("div");
  joinButtons.classList.add("doom-modes-buttons");
  joinButtons.dataset["when"] = "join";
  const status = document.createElement("div");
  status.classList.add("doom-modes-label");
  status.dataset["status"] = "connecting";
  status.textContent = "Connecting…";
  const matchesUl = document.createElement("ul");
  matchesUl.classList.add("doom-modes-matches");
  const emptyLi = document.createElement("li");
  emptyLi.classList.add("doom-modes-empty");
  emptyLi.textContent = "No matches yet…";
  matchesUl.append(emptyLi);
  const backMpBtn = document.createElement("button");
  backMpBtn.classList.add("doom-btn");
  backMpBtn.classList.add("doom-btn--secondary");
  backMpBtn.dataset["action"] = "back-mp";
  backMpBtn.textContent = "Back";
  joinButtons.append(status);
  joinButtons.append(matchesUl);
  joinButtons.append(backMpBtn);
  modesPlaceholder.append(joinButtons);

  stage.append(modesPlaceholder);
  hostEl.mount(stage);

  // Mode lock — first caller wins; the wasm can't be re-instantiated in
  // place. Reset by teardown().
  let bootMode: string | null = null;
  let bootStarted = false;
  // Match-list polling stop — active only while on the "join" sub-screen.
  let joinScanStop: (() => void) | null = null;

  // Delegated click listener on the stage (all picker buttons + the match
  // list live inside it; the canvas has no clickable children). Mirrors the
  // old target.closest(".doom-btn")/getAttribute("data-action") dance via
  // onElementDelegated's DelegatedTarget — dataOf reads the SAME `data-action`/
  // `data-match-id`/`data-host-pubkey` attributes `setData` wrote. No button
  // in this UI is ever disabled (`.doom-btn:disabled` is defensive-only CSS
  // that never actually fires), so the old `!btn.disabled` guard is dropped
  // — it was always true in practice.
  const clickListener = onElementDelegated(stage, "click", (target) => {
    if (target.closest(".doom-btn")) {
      const action = target.dataOf(".doom-btn", "action");
      if (action) onPickerButton(action);
    }
    const liSel = ".doom-modes-matches li:not(.doom-modes-empty)";
    if (target.closest(liSel)) {
      const matchId = target.dataOf(liSel, "matchId");
      const hostPubkey = target.dataOf(liSel, "hostPubkey");
      if (matchId) onJoinPick(matchId, hostPubkey);
    }
  });

  // Dev hooks — useful for devtools testing without going through the UI.
  setDevHook("doomHost", (matchId?: string) => hostMatch(matchId));
  setDevHook("doomJoin", (matchId: string, routerPubkey?: string) =>
    joinMatch(matchId, routerPubkey),
  );

  function setModesState(modesState: string): void {
    modesPlaceholder.dataset["modesState"] = modesState;
  }

  // Reveal the picker on (re)show when nothing has booted yet.
  function showPicker(): void {
    if (!bootStarted) stage.dataset["mode"] = "pick";
  }

  async function onPickerButton(action: string): Promise<void> {
    switch (action) {
      case "sp":
        return singlePlayer();
      case "mp-menu": {
        setModesState("mp");
        // Pre-warm the lobby as soon as the user opts into MP (Trystero needs
        // ~15s/peer for tracker handshakes + WebRTC). Soft-fired.
        net.joinLobby?.()?.catch((err: unknown) => {
          console.warn("[doom] lobby pre-warm failed:", err);
        });
        return;
      }
      case "back-root":
        return setModesState("root");
      case "host":
        await hostMatch();
        return;
      case "join-menu": {
        setModesState("join");
        startJoinScan();
        return;
      }
      case "back-mp": {
        stopJoinScan();
        setModesState("mp");
        return;
      }
    }
  }

  async function onJoinPick(matchId: string, hostPubkey: string | null): Promise<void> {
    stopJoinScan();
    await joinMatch(matchId, hostPubkey);
  }

  // ── Netplay entry points ────────────────────────────────────────────────

  async function singlePlayer(): Promise<void> {
    if (bootStarted) {
      console.warn("[doom] singlePlayer: engine already booted as", bootMode);
      return;
    }
    await bootEngineWhenReady("sp");
  }

  async function hostMatch(matchId: string = randomMatchId()): Promise<unknown> {
    if (bootStarted) {
      console.warn("[doom] hostMatch: engine already booted as", bootMode);
      return null;
    }
    const m = await net.hostMatch(matchId);
    await bootEngineWhenReady("host");
    return m;
  }

  async function joinMatch(matchId: string, routerPubkey?: string | null): Promise<unknown> {
    if (bootStarted) {
      console.warn("[doom] joinMatch: engine already booted as", bootMode);
      return null;
    }
    if (!matchId) throw new Error("joinMatch: matchId required");
    const m = await net.joinMatch(matchId, routerPubkey);
    await bootEngineWhenReady("join");
    return m;
  }

  // Begin live-listing matches while on the join sub-screen. The user can Back
  // out (stopJoinScan) without ever joining anything.
  async function startJoinScan(): Promise<void> {
    stopJoinScan();

    status.textContent = "Connecting…";
    status.dataset["status"] = "connecting";

    let lobbyState: { matches: Map<string, LobbyMatch> } | null;
    try {
      lobbyState = (await net.joinLobby()) as { matches: Map<string, LobbyMatch> } | null;
    } catch (err) {
      const e = err as { code?: string; message?: string } | null;
      status.textContent = "Offline (" + (e?.code || e?.message || "error") + ")";
      status.dataset["status"] = "error";
      return;
    }

    status.textContent = "Online — scanning for matches";
    status.dataset["status"] = "online";

    let lastKey = "";
    let alive = true;
    joinScanStop = () => {
      alive = false;
    };
    const tick = () => {
      if (!alive || !stage.isConnected) return;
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

  function stopJoinScan(): void {
    if (joinScanStop) {
      joinScanStop();
      joinScanStop = null;
    }
  }

  function renderMatches(ul: HTMLElement, matches: LobbyMatch[]): void {
    ul.replaceChildren();
    if (matches.length === 0) {
      const empty = document.createElement("li");
      empty.classList.add("doom-modes-empty");
      empty.textContent = "No matches yet…";
      ul.append(empty);
      return;
    }
    for (const m of matches) {
      const li = document.createElement("li");
      li.dataset["matchId"] = m.matchId;
      if (m.hostPubkey) li.dataset["hostPubkey"] = m.hostPubkey;
      let text = m.label || "match " + m.matchId;
      if (m.currentPlayers != null) {
        text += "  (" + m.currentPlayers + (m.maxPlayers ? "/" + m.maxPlayers : "") + ")";
      }
      li.textContent = text;
      ul.append(li);
    }
  }

  async function bootEngineWhenReady(mode: string): Promise<void> {
    if (bootStarted) return;
    // Only one classic-script SDL engine (DOOM/ScummVM/TIC-80) can run at a
    // time — they share emscripten's window globals. Claim the slot
    // synchronously so a concurrent launch is refused, not booted over us.
    try {
      acquireSlot("doom", "DOOM");
    } catch (e) {
      if (e instanceof EngineBusyError) {
        await alertDialog(`Only one emulator can run at a time. Quit ${e.holderLabel} first.`, {
          title: "Can't start DOOM",
          parent: null, // centered screen modal, not a sheet on the running emulator
        });
        return;
      }
      throw e;
    }

    bootStarted = true;
    bootMode = mode;
    // Hold the slot only while the engine is actually running; on any bail-out
    // reset boot state and release. A live engine is released later by
    // teardown → shutdownEngine.
    let running = false;
    try {
      stopJoinScan();

      let probe: Response;
      try {
        probe = await fetch("vendor/doom/doom.wasm", { method: "HEAD" });
      } catch {
        return;
      }
      if (!probe.ok) return;

      // Mode → chocolate-doom args. The -wss URL is a stub; net.js' polyfill
      // intercepts WebSocket construction so the actual URL is meaningless.
      let extraArgs: string[] = [];
      if (mode === "host") extraArgs = ["-server", "-wss", "ws://router/"];
      if (mode === "join") extraArgs = ["-connect", "1", "-wss", "ws://router/"];

      const engine = await import("./engine.ts");
      // User WADs from /Home/Games only in single-player — netplay peers must
      // agree on game data, so MP always boots the shareware WAD.
      await engine.bootEngine({
        host,
        extraArgs,
        useUserWads: mode === "sp",
      });
      stage.dataset["engine"] = "ready";
      // Pull focus to the canvas so SDL2 sees the very next keydown.
      queueMicrotask(() => host.focus());
      running = true;
    } finally {
      if (!running) {
        bootStarted = false;
        bootMode = null;
        releaseSlot("doom");
      }
    }
  }

  async function teardown(): Promise<void> {
    stopJoinScan();
    clickListener();
    try {
      // shutdownEngine releases the emulator slot internally (see engine.ts).
      const { shutdownEngine } = await import("./engine.ts");
      await shutdownEngine();
    } catch (e) {
      console.warn("[doom] quit teardown failed:", e);
    }
    await net.leaveLobby?.();
    await net.leaveMatch?.();
    net.uninstallPolyfill?.();
    bootMode = null;
    bootStarted = false;
  }

  return { showPicker, teardown };
}

function randomMatchId(): string {
  return Math.random().toString(36).slice(2, 10);
}
