// doom-window.ts — the driver for DOOM. The toolkit view (view.ts) builds
// the black stage Widget and hands it here; this file owns the
// mode-picker overlay (Single Player / Multi Player / Host / Join / match
// list) and the netplay state machine + boot/teardown lifecycle. The
// irreducibly-DOM half — the SDL `<canvas>` (id MUST be "canvas": the
// off-thread PROXY_TO_PTHREAD build resolves the pthread-owned
// OffscreenCanvas by that id), specialHTMLTargets/getElementById wiring,
// the boot-time focus grab + refocus guard, and the glue teardown
// choreography — lives in the platform engine capability,
// which this file drives through its typed, DOM-free surface only.
//
// DOM-FREE (#627 Phase 3 §3): checked with the no-DOM lib by
// tsconfig.nodom.json. The stage and picker are direct Widget composition;
// which owns the vendor SDL canvas.
// engine.ts (wasm boot/teardown state machine, also DOM-free now) is
// imported for its real types; net.js (Trystero + WebSocket polyfill) and
// buzz-bridge.js stay `.js`/`.ts` program modules.
//
// The picker has three steps (root → mp → join). Network connection only
// fires when the user clicks Host/Join (or enters the join sub-screen,
// which begins scanning). Single-player never touches the network.

import { getProc } from "../../sdk/system/apps.ts";
import { alertDialog } from "../../sdk/system/dialog.ts";
import { acquireSlot, releaseSlot, EngineBusyError } from "../../sdk/lib/emscripten.ts";
import {
  Box,
  Button,
  EngineSurface,
  InlineCode,
  Span,
  hexColor as hex,
  rgbColor as rgb,
  transparentColor as transparent,
  Style,
  type DoomBootPolicy,
} from "../../sdk/gui/toolkit.ts";
import { setDevHook } from "../../sdk/platform/dev-hooks.ts";
import { readVfsTree } from "../../sdk/lib/wasm-fs.ts";
import * as net from "./net.ts";

type DoomMode = "sp" | "host" | "join";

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
    .background(hex("#000"))
    .w(640)
    .h(480)
    .flexRow()
    .items("center")
    .justify("center");
  container.child(stage);
  const engineSurface = new EngineSurface("doom")
    .absolute()
    .inset(0)
    .park()
    .onStatus((message) => {
      if (message === "Idle") engineSurface.park();
    });
  stage.child(engineSurface);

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
      .background(hex("#050000"))
      .radialGradient(
        "ellipse",
        [50, 50],
        [{ color: rgb(80, 8, 8, 0.45) }, { color: rgb(0, 0, 0, 0.85), position: 60 }],
      )
      .foreground(hex("#eee"))
      .font("'VT323', monospace");
  const title = (): Span =>
    new Span("DOOM")
      .workbenchFont()
      .size(42)
      .letterSpacing(0.18)
      .foreground(hex("#d83b2c"))
      .textShadow(rgb(0, 0, 0, 0.7), 0, 2, 0);
  const modeButtons = (): Box => new Box().flexCol().gap(10).mT(18).minW(220);
  const modeButton = (label: string, variant: "normal" | "primary" | "secondary" = "normal") => {
    const button = new Button(label)
      .font("'VT323', monospace")
      .size(15)
      .padY(9)
      .padX(14)
      .background(
        variant === "secondary"
          ? transparent()
          : rgb(216, 59, 44, variant === "primary" ? 0.35 : 0.18),
      )
      .border(variant === "secondary" ? rgb(255, 255, 255, 0.25) : rgb(216, 59, 44, 0.55))
      .foreground(hex("#eee"))
      .cursor("pointer")
      .letterSpacing(0.05)
      .align("center")
      .when(variant === "primary", (b) => b.weight(600))
      .when(variant === "secondary", (b) => b.opacity(0.75));
    return button.hover(
      variant === "primary"
        ? new Style().background(rgb(216, 59, 44, 0.55))
        : variant === "secondary"
          ? new Style().background(rgb(255, 255, 255, 0.08)).opacity(1)
          : new Style().background(rgb(216, 59, 44, 0.32)),
    );
  };

  // Placeholder (empty state)
  const readmeHint = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .size(14)
    .opacity(0.6)
    .child(new Span("See"));
  readmeHint.child(
    new InlineCode("vendor/doom/README.md")
      .size(12)
      .padY(1)
      .padX(4)
      .background(rgb(255, 255, 255, 0.08))
      .rounded(2),
  );
  const placeholderEmpty = placeholder().children([
    title(),
    new Span("Engine artifacts not vendored.").size(16).opacity(0.85),
    readmeHint,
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
    .codeFont()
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
    .border(rgb(216, 59, 44, 0.4))
    .background(rgb(0, 0, 0, 0.4));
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
    engineSurface.park();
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
    startEngine("sp");
  }

  async function hostMatch(matchId: string = randomMatchId()): Promise<unknown> {
    if (bootStarted) {
      console.warn("[doom] hostMatch: engine already booted as", bootMode);
      return null;
    }
    const m = await net.hostMatch(matchId);
    startEngine("host");
    return m;
  }

  async function joinMatch(matchId: string, routerPubkey?: string | null): Promise<unknown> {
    if (bootStarted) {
      console.warn("[doom] joinMatch: engine already booted as", bootMode);
      return null;
    }
    if (!matchId) throw new Error("joinMatch: matchId required");
    const m = await net.joinMatch(matchId, routerPubkey);
    startEngine("join");
    return m;
  }

  function startEngine(mode: DoomMode): void {
    void bootEngineWhenReady(mode).then((policy) => {
      if (policy) engineSurface.unpark().load({ url: `doom://${mode}`, doom: policy });
      else engineSurface.park();
    });
  }

  // Begin live-listing matches while on the join sub-screen. The user can Back
  // out (stopJoinScan) without ever joining anything.
  async function startJoinScan(): Promise<void> {
    stopJoinScan();

    status.text("Connecting…").foreground(hex("#eee")).opacity(0.7);

    let lobbyState: { matches: Map<string, LobbyMatch> } | null;
    try {
      lobbyState = (await net.joinLobby()) as { matches: Map<string, LobbyMatch> } | null;
    } catch (err) {
      const e = err as { code?: string; message?: string } | null;
      status
        .text("Offline (" + (e?.code || e?.message || "error") + ")")
        .foreground(hex("#d83b2c"));
      return;
    }

    status.text("Online — scanning for matches").foreground(hex("#79c46a")).opacity(1);

    let lastKey = "";
    let alive = true;
    joinScanStop = () => {
      alive = false;
    };
    const tick = () => {
      if (!alive || stage.lifecycle !== "mounted") return;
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
        .hover(new Style().background(rgb(216, 59, 44, 0.25)))
        .onClick(() => void onJoinPick(m.matchId, m.hostPubkey ?? null));
      matchRows.push(row);
      matches.child(row);
    }
  }

  renderMatches([]);

  async function bootEngineWhenReady(mode: DoomMode): Promise<DoomBootPolicy | null> {
    if (bootStarted) return null;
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
          // Goes with the app when it is killed or quit.
          signal: getProc("doom").signal,
        });
        return null;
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

      let probe;
      try {
        probe = await fetch("vendor/doom/doom.wasm", { method: "HEAD" });
      } catch {
        return null;
      }
      if (!probe.ok) return null;

      // Mode → chocolate-doom args. The -wss URL is a stub; net.js' polyfill
      // intercepts WebSocket construction so the actual URL is meaningless.
      let extraArgs: string[] = [];
      if (mode === "host") extraArgs = ["-server", "-wss", "ws://router/"];
      if (mode === "join") extraArgs = ["-connect", "1", "-wss", "ws://router/"];

      // User WADs from /Home/Games only in single-player — netplay peers must
      // agree on game data, so MP always boots the shareware WAD. The platform
      // vendor owns the native host and performs the actual engine boot.
      placeholderEmpty.display("none");
      modesPlaceholder.display("none");
      running = true;
      const userWads =
        mode === "sp"
          ? await readVfsTree("/Home/Games", {
              filter: (rel: string) => rel.toLowerCase().endsWith(".wad"),
            }).catch((error: unknown) => {
              console.warn("[doom] /Home/Games WAD import failed:", error);
              return [];
            })
          : [];
      return { extraArgs, useUserWads: mode === "sp", userWads };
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
    // The platform owns native engine teardown; app policy only releases its
    // slot and leaves the network session.
    engineSurface.dispose();
    releaseSlot("doom");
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
