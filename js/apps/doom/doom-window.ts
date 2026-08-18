// doom-window.ts — the driver for DOOM. The toolkit view (view.ts) builds
// the black stage Widget and hands it here; this file owns the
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
// tsconfig.nodom.json. The stage and picker are direct Widget composition;
// only EngineHost owns the vendor SDL canvas.
// engine.ts (wasm boot/teardown state machine, also DOM-free now) is
// imported for its real types; net.js (Trystero + WebSocket polyfill) and
// buzz-bridge.js stay `.js`/`.ts` program modules.
//
// The picker has three steps (root → mp → join). Network connection only
// fires when the user clicks Host/Join (or enters the join sub-screen,
// which begins scanning). Single-player never touches the network.

import { alertDialog } from "../../dialog.ts";
import { acquireSlot, releaseSlot, EngineBusyError } from "../../emscripten-slot.ts";
import { Box, Button, InlineCode, Span } from "../../../sdk/gui/toolkit.ts";
import { setDevHook } from "../../../sdk/platform/dom.ts";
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

export interface DoomDriver {
  /** Re-show: reveal the mode picker (no-op if an engine is already booted). */
  showPicker(): void;
  teardown(): Promise<void>;
}

export function createDoomDriver(container: Box): DoomDriver {
  const stage = new Box()
    .relative()
    .clip()
    .bg("#000")
    .w(640)
    .h(480)
    .flexRow()
    .items("center")
    .justify("center");
  const stageElement = stage.__deprecated_el;
  container.child(stage);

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
    attach: stageElement,
    size: { width: 640, height: 480 },
    tabIndex: -1,
    // The original stage markup carried oncontextmenu="event.preventDefault()"
    // — without it, right-click over the engine canvas pops the browser menu.
    contextMenu: "suppress",
  });
  const engineCanvas = host.canvasEl();
  engineCanvas.style.display = "block";
  engineCanvas.style.width = "640px";
  engineCanvas.style.height = "480px";
  engineCanvas.style.imageRendering = "pixelated";
  engineCanvas.style.background = "#000";
  engineCanvas.style.outline = "0";
  engineCanvas.style.visibility = "hidden";

  const placeholder = (): Box =>
    new Box()
      .absolute()
      .inset(0)
      .flexCol()
      .items("center")
      .justify("center")
      .gap(6)
      .align("center")
      .p(24)
      .bg("radial-gradient(ellipse at center, rgb(80 8 8 / 0.45), rgb(0 0 0 / 0.85) 60%), #050000")
      .color("#eee")
      .font("'VT323', monospace");
  const title = (): Span =>
    new Span("DOOM")
      .font("'Workbench', monospace")
      .size(42)
      .letterSpacing(0.18)
      .color("#d83b2c")
      .textShadow("0 2px 0 rgb(0 0 0 / 0.7)");
  const modeButtons = (): Box => new Box().flexCol().gap(10).mT(18).minW(220);
  const modeButton = (label: string, variant: "normal" | "primary" | "secondary" = "normal") => {
    const button = new Button(label)
      .font("'VT323', monospace")
      .size(15)
      .padY(9)
      .padX(14)
      .bg(
        variant === "secondary"
          ? "transparent"
          : `rgb(216 59 44 / ${variant === "primary" ? 0.35 : 0.18})`,
      )
      .border(variant === "secondary" ? "rgb(255 255 255 / 0.25)" : "rgb(216 59 44 / 0.55)")
      .color("#eee")
      .cursor("pointer")
      .letterSpacing(0.05)
      .align("center")
      .when(variant === "primary", (b) => b.weight(600))
      .when(variant === "secondary", (b) => b.opacity(0.75));
    return button.hover((b) =>
      variant === "primary"
        ? b.bg("rgb(216 59 44 / 0.55)")
        : variant === "secondary"
          ? b.bg("rgb(255 255 255 / 0.08)").opacity(1)
          : b.bg("rgb(216 59 44 / 0.32)"),
    );
  };

  // Placeholder (empty state)
  const placeholderEmpty = placeholder().children([
    title(),
    new Span("Engine artifacts not vendored.").size(16).opacity(0.85),
    new Box()
      .flexRow()
      .items("center")
      .gap(4)
      .size(14)
      .opacity(0.6)
      .children([
        new Span("See"),
        new InlineCode("vendor/doom/README.md")
          .font("'Geist Mono', monospace")
          .size(12)
          .padY(1)
          .padX(4)
          .bg("rgb(255 255 255 / 0.08)")
          .rounded(2),
      ]),
  ]);

  // Modes placeholder
  const modesPlaceholder = placeholder().display("none").child(title());

  // Root mode buttons
  const rootButtons = modeButtons().children([
    modeButton("Single Player", "primary").onClick(() => void singlePlayer()),
    modeButton("Multi Player").onClick(() => {
      setModesState("mp");
      net.joinLobby?.()?.catch((err: unknown) => {
        console.warn("[doom] lobby pre-warm failed:", err);
      });
    }),
  ]);

  // MP mode buttons
  const mpButtons = modeButtons()
    .display("none")
    .children([
      modeButton("Host Game", "primary").onClick(() => void hostMatch()),
      modeButton("Join Game").onClick(() => {
        setModesState("join");
        void startJoinScan();
      }),
      modeButton("Back", "secondary").onClick(() => setModesState("root")),
    ]);

  // Join mode buttons
  const status = new Span("Connecting…")
    .font("'Geist Mono', monospace")
    .size(11)
    .letterSpacing(0.1)
    .opacity(0.7)
    .align("center");
  const matches = new Box()
    .flexCol()
    .gap(2)
    .minW(260)
    .maxH(160)
    .scrollY()
    .border("rgb(216 59 44 / 0.4)")
    .bg("rgb(0 0 0 / 0.4)");
  const joinButtons = modeButtons()
    .display("none")
    .children([
      status,
      matches,
      modeButton("Back", "secondary").onClick(() => {
        stopJoinScan();
        setModesState("mp");
      }),
    ]);

  modesPlaceholder.children([rootButtons, mpButtons, joinButtons]);
  stage.children([placeholderEmpty, modesPlaceholder]);

  // Mode lock — first caller wins; the wasm can't be re-instantiated in
  // place. Reset by teardown().
  let bootMode: string | null = null;
  let bootStarted = false;
  // Match-list polling stop — active only while on the "join" sub-screen.
  let joinScanStop: (() => void) | null = null;
  let matchRows: Box[] = [];

  // Dev hooks — useful for devtools testing without going through the UI.
  setDevHook("doomHost", (matchId?: string) => hostMatch(matchId));
  setDevHook("doomJoin", (matchId: string, routerPubkey?: string) =>
    joinMatch(matchId, routerPubkey),
  );

  function setModesState(modesState: string): void {
    rootButtons.display(modesState === "root" ? "flex" : "none");
    mpButtons.display(modesState === "mp" ? "flex" : "none");
    joinButtons.display(modesState === "join" ? "flex" : "none");
  }

  // Reveal the picker on (re)show when nothing has booted yet.
  function showPicker(): void {
    if (bootStarted) return;
    placeholderEmpty.display("none");
    modesPlaceholder.display("flex");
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

    status.text("Connecting…").color("#eee").opacity(0.7);

    let lobbyState: { matches: Map<string, LobbyMatch> } | null;
    try {
      lobbyState = (await net.joinLobby()) as { matches: Map<string, LobbyMatch> } | null;
    } catch (err) {
      const e = err as { code?: string; message?: string } | null;
      status.text("Offline (" + (e?.code || e?.message || "error") + ")").color("#d83b2c");
      return;
    }

    status.text("Online — scanning for matches").color("#79c46a").opacity(1);

    let lastKey = "";
    let alive = true;
    joinScanStop = () => {
      alive = false;
    };
    const tick = () => {
      if (!alive || !stage.isConnected()) return;
      const entries = lobbyState ? [...lobbyState.matches.values()] : [];
      const key = entries.map((m) => m.matchId + ":" + m.hostPeerId).join("|");
      if (key !== lastKey) {
        lastKey = key;
        renderMatches(entries);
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

  function renderMatches(entries: LobbyMatch[]): void {
    for (const row of matchRows) row.dispose();
    matchRows = [];
    matches.clearChildren();
    if (entries.length === 0) {
      const empty = new Box()
        .text("No matches yet…")
        .padY(4)
        .padX(8)
        .opacity(0.5)
        .italic()
        .cursor("default")
        .align("center");
      matchRows.push(empty);
      matches.child(empty);
      return;
    }
    for (const m of entries) {
      let text = m.label || "match " + m.matchId;
      if (m.currentPlayers != null) {
        text += "  (" + m.currentPlayers + (m.maxPlayers ? "/" + m.maxPlayers : "") + ")";
      }
      const row = new Box()
        .text(text)
        .padY(4)
        .padX(8)
        .cursor("pointer")
        .align("left")
        .hover((r) => r.bg("rgb(216 59 44 / 0.25)"))
        .onClick(() => void onJoinPick(m.matchId, m.hostPubkey ?? null));
      matchRows.push(row);
      matches.child(row);
    }
  }

  renderMatches([]);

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
      placeholderEmpty.display("none");
      modesPlaceholder.display("none");
      engineCanvas.style.visibility = "visible";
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
