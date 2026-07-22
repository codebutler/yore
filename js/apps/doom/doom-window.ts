// doom-window.ts — the DOM-owning driver for DOOM. The toolkit view (view.ts)
// builds the black stage host and hands it here via `.hostEl()`; everything that
// genuinely needs DOM — the SDL <canvas> (id MUST be "canvas": the off-thread
// PROXY_TO_PTHREAD build resolves the pthread-owned OffscreenCanvas by that id),
// the mode-picker overlay + its click handling, the live match-list scanning,
// and the boot/teardown lifecycle — lives here. Same seam as dosbox/
// dosbox-window.ts: a typed `.ts` driver reached from index.ts. DOM-typed:
// checked with the real `dom` lib by tsconfig.drivers.json (whose `files` list
// also exempts it from the no-DOM gate), zero `any` — the `.hostEl()` element
// is cast once at entry. engine.ts (wasm boot/teardown, also a DOM-typed
// driver — see engine.ts's own header) is imported for its real types; net.js
// (Trystero + WebSocket polyfill) and buzz-bridge.js stay `.js` modules.
//
// The picker has three steps (root → mp → join). Network connection only fires
// when the user clicks Host/Join (or enters the join sub-screen, which begins
// scanning). Single-player never touches the network.

import { alertDialog } from "../../dialog.ts";
import { acquireSlot, releaseSlot, EngineBusyError } from "../../emscripten-slot.ts";
import { createEl, wrapUnknown, type El } from "../../../sdk/platform/dom.ts";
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

// Note: Stage DOM structure is now built programmatically using El APIs
// instead of innerHTML from an HTML template string.

// The classic style.css, verbatim (bare selectors — the shadow is the scope).
const STAGE_CSS = `
cb-body { padding: 0; }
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

const styledRoots = new WeakSet();
function ensureStyles(host: El): void {
  const root = host.raw.getRootNode();
  // Check if root is valid (a ShadowRoot or the document)
  if (root == null || typeof root !== "object") return;
  if (!("adoptedStyleSheets" in root)) return;
  if (styledRoots.has(root)) return;
  styledRoots.add(root);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(STAGE_CSS);
  const rootWithSheets = root as unknown as { adoptedStyleSheets: CSSStyleSheet[] };
  rootWithSheets.adoptedStyleSheets = [...(rootWithSheets.adoptedStyleSheets || []), sheet];
}

export interface DoomDriver {
  /** Re-show: reveal the mode picker (no-op if an engine is already booted). */
  showPicker(): void;
  teardown(): Promise<void>;
}

export function createDoomDriver(hostEl: unknown): DoomDriver {
  const host = wrapUnknown(hostEl);
  ensureStyles(host);

  // Build the stage structure from HTML
  const stage = createEl("div");
  stage.addClass("doom-stage");

  // Canvas
  const canvas = createEl("canvas");
  canvas.addClass("doom-canvas");
  canvas.attr("id", "canvas");
  canvas.attr("width", "640");
  canvas.attr("height", "480");
  canvas.attr("tabindex", "-1");
  // The original stage markup carried oncontextmenu="event.preventDefault()" —
  // without it, right-click over the engine canvas pops the browser menu.
  canvas.on("contextmenu", (e) => e.preventDefault());
  stage.append(canvas);

  // Placeholder (empty state)
  const placeholderEmpty = createEl("div");
  placeholderEmpty.addClass("doom-placeholder");
  placeholderEmpty.setData("state", "empty");
  const titleEmpty = createEl("div");
  titleEmpty.addClass("doom-placeholder-title");
  titleEmpty.text("DOOM");
  const lineEmpty = createEl("div");
  lineEmpty.addClass("doom-placeholder-line");
  lineEmpty.text("Engine artifacts not vendored.");
  const hintEmpty = createEl("div");
  hintEmpty.addClass("doom-placeholder-line");
  hintEmpty.addClass("doom-placeholder-hint");
  const codeEmpty = createEl("code");
  codeEmpty.text("vendor/doom/README.md");
  hintEmpty.text("See ");
  hintEmpty.append(codeEmpty);
  placeholderEmpty.append(titleEmpty);
  placeholderEmpty.append(lineEmpty);
  placeholderEmpty.append(hintEmpty);
  stage.append(placeholderEmpty);

  // Modes placeholder
  const modesPlaceholder = createEl("div");
  modesPlaceholder.addClass("doom-placeholder");
  modesPlaceholder.addClass("doom-modes");
  modesPlaceholder.setData("state", "pick");
  modesPlaceholder.setData("modesState", "root");

  const titleModes = createEl("div");
  titleModes.addClass("doom-placeholder-title");
  titleModes.text("DOOM");
  modesPlaceholder.append(titleModes);

  // Root mode buttons
  const rootButtons = createEl("div");
  rootButtons.addClass("doom-modes-buttons");
  rootButtons.setData("when", "root");
  const spBtn = createEl("button");
  spBtn.addClass("doom-btn");
  spBtn.addClass("doom-btn--primary");
  spBtn.setData("action", "sp");
  spBtn.text("Single Player");
  const mpBtn = createEl("button");
  mpBtn.addClass("doom-btn");
  mpBtn.setData("action", "mp-menu");
  mpBtn.text("Multi Player");
  rootButtons.append(spBtn);
  rootButtons.append(mpBtn);
  modesPlaceholder.append(rootButtons);

  // MP mode buttons
  const mpButtons = createEl("div");
  mpButtons.addClass("doom-modes-buttons");
  mpButtons.setData("when", "mp");
  const hostBtn = createEl("button");
  hostBtn.addClass("doom-btn");
  hostBtn.addClass("doom-btn--primary");
  hostBtn.setData("action", "host");
  hostBtn.text("Host Game");
  const joinMenuBtn = createEl("button");
  joinMenuBtn.addClass("doom-btn");
  joinMenuBtn.setData("action", "join-menu");
  joinMenuBtn.text("Join Game");
  const backRootBtn = createEl("button");
  backRootBtn.addClass("doom-btn");
  backRootBtn.addClass("doom-btn--secondary");
  backRootBtn.setData("action", "back-root");
  backRootBtn.text("Back");
  mpButtons.append(hostBtn);
  mpButtons.append(joinMenuBtn);
  mpButtons.append(backRootBtn);
  modesPlaceholder.append(mpButtons);

  // Join mode buttons
  const joinButtons = createEl("div");
  joinButtons.addClass("doom-modes-buttons");
  joinButtons.setData("when", "join");
  const status = createEl("div");
  status.addClass("doom-modes-label");
  status.setData("status", "connecting");
  status.text("Connecting…");
  const matchesUl = createEl("ul");
  matchesUl.addClass("doom-modes-matches");
  const emptyLi = createEl("li");
  emptyLi.addClass("doom-modes-empty");
  emptyLi.text("No matches yet…");
  matchesUl.append(emptyLi);
  const backMpBtn = createEl("button");
  backMpBtn.addClass("doom-btn");
  backMpBtn.addClass("doom-btn--secondary");
  backMpBtn.setData("action", "back-mp");
  backMpBtn.text("Back");
  joinButtons.append(status);
  joinButtons.append(matchesUl);
  joinButtons.append(backMpBtn);
  modesPlaceholder.append(joinButtons);

  stage.append(modesPlaceholder);
  host.append(stage);

  // Keep references for event scanning and boot
  const stageRef = stage;
  const canvasRef = canvas;

  // Mode lock — first caller wins; the wasm can't be re-instantiated in place.
  // Reset by teardown().
  let bootMode: string | null = null;
  let bootStarted = false;
  // Match-list polling stop — active only while on the "join" sub-screen.
  let joinScanStop: (() => void) | null = null;

  // Listen on the host (all picker buttons + match list live inside it).
  const clickListener = host.on("click", (e: Event) => {
    // Work with EventTarget properties that are universally available
    if (e.target == null) return;

    // Check if target has closest method (Element interface)
    const target = e.target as unknown as {
      closest?(selector: string): unknown;
      getAttribute?(attr: string): string | null;
      disabled?: boolean;
      dataset?: Record<string, string>;
    };

    if (target.closest) {
      // Check for button clicks
      const btnTarget = target.closest(".doom-btn");
      if (
        btnTarget &&
        typeof btnTarget === "object" &&
        "disabled" in btnTarget &&
        "getAttribute" in btnTarget
      ) {
        const btn = btnTarget as { disabled: boolean; getAttribute(attr: string): string | null };
        if (!btn.disabled) {
          const action = btn.getAttribute("data-action");
          if (action) onPickerButton(action);
        }
      }

      // Check for match list item clicks
      const matchLiTarget = target.closest(".doom-modes-matches li:not(.doom-modes-empty)");
      if (matchLiTarget && typeof matchLiTarget === "object" && "dataset" in matchLiTarget) {
        const li = matchLiTarget as { dataset: Record<string, string> };
        onJoinPick(li);
      }
    }
  });

  // Dev hooks — useful for devtools testing without going through the UI.
  window.doomHost = (matchId?: string) => hostMatch(matchId);
  window.doomJoin = (matchId: string, routerPubkey?: string) => joinMatch(matchId, routerPubkey);

  function setModesState(modesState: string): void {
    modesPlaceholder.setData("modesState", modesState);
  }

  // Reveal the picker on (re)show when nothing has booted yet.
  function showPicker(): void {
    if (stage && !bootStarted) stage.setData("mode", "pick");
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

  async function onJoinPick(liData: { dataset: Record<string, string> }): Promise<void> {
    const matchId = liData.dataset.matchId;
    const hostPub = liData.dataset.hostPubkey || null;
    if (!matchId) return;
    stopJoinScan();
    await joinMatch(matchId, hostPub);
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
    if (!status || !matchesUl) return;

    status.text("Connecting…");
    status.setData("status", "connecting");

    let lobbyState: { matches: Map<string, LobbyMatch> } | null;
    try {
      lobbyState = (await net.joinLobby()) as { matches: Map<string, LobbyMatch> } | null;
    } catch (err) {
      const e = err as { code?: string; message?: string } | null;
      status.text("Offline (" + (e?.code || e?.message || "error") + ")");
      status.setData("status", "error");
      return;
    }

    status.text("Online — scanning for matches");
    status.setData("status", "online");

    let lastKey = "";
    let alive = true;
    joinScanStop = () => {
      alive = false;
    };
    const tick = () => {
      if (!alive || !host.raw.isConnected) return;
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

  function renderMatches(ul: El, matches: LobbyMatch[]): void {
    ul.clearChildren();
    if (matches.length === 0) {
      const empty = createEl("li");
      empty.addClass("doom-modes-empty");
      empty.text("No matches yet…");
      ul.append(empty);
      return;
    }
    for (const m of matches) {
      const li = createEl("li");
      li.setData("matchId", m.matchId);
      if (m.hostPubkey) li.setData("hostPubkey", m.hostPubkey);
      let text = m.label || "match " + m.matchId;
      if (m.currentPlayers != null) {
        text += "  (" + m.currentPlayers + (m.maxPlayers ? "/" + m.maxPlayers : "") + ")";
      }
      li.text(text);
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

      if (!stageRef) return;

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
        canvas: canvasRef.raw as HTMLCanvasElement,
        stage: stageRef.raw as HTMLElement,
        extraArgs,
        useUserWads: mode === "sp",
      });
      stageRef.setData("engine", "ready");
      // Pull focus to the canvas so SDL2 sees the very next keydown.
      queueMicrotask(() => canvasRef.focus({ preventScroll: true }));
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
    // Dispose of event listeners
    if (clickListener) clickListener();
    try {
      // shutdownEngine releases the emulator slot internally (see engine.ts).
      const { shutdownEngine } = await import("./engine.ts");
      shutdownEngine();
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
