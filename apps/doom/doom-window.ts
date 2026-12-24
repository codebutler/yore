import { AsyncRetirement } from "../../sdk/std/async-retirement.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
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
// sdk/lib/doom.ts runs the engine in a worker drawing into a retained
// Canvas; net.ts (the YoreNet match) supplies its game socket.
//
// The picker has three steps (root → mp → join). Network connection only
// fires when the user clicks Host/Join (or enters the join sub-screen,
// which begins scanning). Single-player never touches the network.

import {
  Box,
  Button,
  Canvas,
  hexColor as hex,
  rgbColor as rgb,
  transparentColor as transparent,
  Style,
  type EngineSurfaceLoad,
  type KeyStrokeSample,
  Text,
} from "../../sdk/gui/toolkit.ts";
import { setDevHook } from "../../sdk/system/diagnostics.ts";
import { readVfsTree } from "../../sdk/lib/wasm-fs.ts";
import * as net from "./net.ts";
import { startDoom, type DoomSession } from "../../sdk/lib/doom.ts";
import { folder } from "../../sdk/system/files.ts";
import type { DoomTouchKey, DoomTouchKeyHandler } from "./view.ts";

class DoomInputCanvas extends Canvas {
  #keyListeners: Array<(sample: KeyStrokeSample) => unknown> = [];
  override onKeyStroke(handler: Parameters<Canvas["onKeyStroke"]>[0]): this {
    this.#keyListeners.push(handler);
    return super.onKeyStroke(handler);
  }
  sendVirtualKey(kind: "down" | "up", spec: DoomTouchKey): void {
    const sample: KeyStrokeSample = {
      kind,
      key: spec.key,
      code: spec.code,
      keyCode: spec.keyCode,
      location: 0,
      repeat: false,
      composing: false,
      inText: false,
      inLocalControl: false,
      shift: false,
      ctrl: spec.ctrl ?? false,
      alt: spec.alt ?? false,
      meta: false,
    };
    for (const listener of this.#keyListeners) listener(sample);
  }
}

const DOOM_FRAME_W = 640;
const DOOM_FRAME_H = 480;

type DoomMode = "sp" | "host" | "join";

export interface DoomDriver {
  /** Re-show: reveal the mode picker (no-op if an engine is already booted). */
  showPicker(): void;
  teardown(): Promise<void>;
}

export function createDoomDriver(
  container: Box,
  bindTouchKeys?: (handler: DoomTouchKeyHandler) => void,
): DoomDriver {
  let disposed = false;
  const isLive = () => !disposed;
  const retirement = new AsyncRetirement();
  const returnedJobs = new Set<Promise<unknown>>();
  let teardownCompletion: Promise<void> | null = null;
  const cleanupFailures: unknown[] = [];
  let scanRevision = 0;
  function returned<T>(completion: Promise<T>): Promise<T> {
    returnedJobs.add(completion);
    void completion.then(
      () => returnedJobs.delete(completion),
      () => returnedJobs.delete(completion),
    );
    return completion;
  }
  const stage = new Box()
    .relative()
    .clip()
    .fill()
    .minW(0)
    .minH(0)
    .background(hex("#000"))
    .flexRow()
    .items("center")
    .justify("center");
  container.child(stage);
  let engineCanvas: DoomInputCanvas | null = null;
  let engineSession: DoomSession | null = null;
  let engineBoot: AbortController | null = null;
  // Over the last picture, where one is left.
  const engineError = new Text("")
    .absolute()
    .inset(0)
    .z(1)
    .p(24)
    .background(hex("#000"))
    .foreground(hex("#f4f4f4"))
    .display("none");
  stage.child(engineError);

  let stageSize = { width: DOOM_FRAME_W, height: DOOM_FRAME_H };
  function fitCanvas(): void {
    const canvas = engineCanvas;
    if (!canvas) return;
    const s = Math.min(stageSize.width / DOOM_FRAME_W, stageSize.height / DOOM_FRAME_H);
    if (s <= 0) return;
    canvas.w(Math.round(DOOM_FRAME_W * s)).h(Math.round(DOOM_FRAME_H * s));
  }
  stage.onResize((e) => {
    if (e.id !== stage.id || e.width <= 0 || e.height <= 0) return;
    stageSize = { width: e.width, height: e.height };
    fitCanvas();
  });
  bindTouchKeys?.((kind, spec) => {
    engineCanvas?.sendVirtualKey(kind, spec);
  });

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
      .radialGradient("ellipse", 50, 50, [
        { color: rgb(80, 8, 8, 0.45) },
        { color: rgb(0, 0, 0, 0.85), position: 60 },
      ])
      .foreground(hex("#eee"))
      .font("'VT323', monospace");
  const title = (): Text =>
    new Text("DOOM")
      .style("inline")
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
      .align("center");
    if (variant === "primary") button.weight(600);
    if (variant === "secondary") button.opacity(0.75);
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
    .child(new Text("See").style("inline"));
  readmeHint.child(
    new Text("vendor/doom/README.md")
      .style("code")
      .size(12)
      .padY(1)
      .padX(4)
      .background(rgb(255, 255, 255, 0.08))
      .rounded(2),
  );
  const placeholderEmpty = placeholder().children([
    title(),
    new Text("Engine artifacts not vendored.").style("inline").size(16).opacity(0.85),
    readmeHint,
  ]);

  // Modes placeholder
  const modesPlaceholder = placeholder().display("none").child(title());

  // Root mode buttons
  const rootButtons = modeButtons().children([
    modeButton("Single Player", "primary").onClick(() => singlePlayer()),
    modeButton("Multi Player").onClick(() => {
      if (!isLive()) return;
      setModesState("mp");
      return returned(
        net.joinLobby().catch((err: unknown) => {
          console.warn("[doom] lobby pre-warm failed:", err);
        }),
      );
    }),
  ]);

  // MP mode buttons
  const mpButtons = modeButtons()
    .display("none")
    .children([
      modeButton("Host Game", "primary").onClick(() => hostMatch()),
      modeButton("Join Game").onClick(() => {
        setModesState("join");
        return returned(startJoinScan());
      }),
      modeButton("Back", "secondary").onClick(() => {
        setModesState("root");
      }),
    ]);

  // Join mode buttons
  const status = new Text("Connecting…")
    .style("inline")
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
  setDevHook("doomJoin", (matchId: string, routerPubkey?: string, hostPeerId?: string) =>
    joinMatch(matchId, routerPubkey, hostPeerId),
  );

  function setModesState(modesState: string): void {
    if (!isLive()) return;
    rootButtons.display(modesState === "root" ? "flex" : "none");
    mpButtons.display(modesState === "mp" ? "flex" : "none");
    joinButtons.display(modesState === "join" ? "flex" : "none");
  }

  // Reveal the picker on (re)show when nothing has booted yet.
  function showPicker(): void {
    if (!isLive() || bootStarted) return;
    engineCanvas?.display("none");
    placeholderEmpty.display("none");
    modesPlaceholder.display("flex");
  }

  async function onJoinPick(match: net.ListedMatch): Promise<void> {
    stopJoinScan();
    await joinMatch(match.matchId, match.hostPubkey, match.hostPeerId);
  }

  // ── Netplay entry points ────────────────────────────────────────────────

  function singlePlayer(): Promise<void> {
    return promiseFrom(() => {
      if (!isLive()) return;
      if (bootStarted) {
        console.warn("[doom] singlePlayer: engine already booted as", bootMode);
        return;
      }
      startEngine("sp");
    });
  }

  function hostMatch(matchId: string = randomMatchId()): Promise<unknown> {
    if (!isLive()) return Promise.resolve(null);
    return returned(host(matchId));
  }
  async function host(matchId: string): Promise<unknown> {
    if (bootStarted) {
      console.warn("[doom] hostMatch: engine already booted as", bootMode);
      return null;
    }
    const m = await net.hostMatch(matchId);
    if (!isLive()) return m;
    startEngine("host");
    return m;
  }

  function joinMatch(...match: Parameters<typeof join>): Promise<unknown> {
    if (!isLive()) return Promise.resolve(null);
    return returned(join(...match));
  }
  async function join(
    matchId: string,
    routerPubkey?: string | null,
    hostPeerId?: string | null,
  ): Promise<unknown> {
    if (bootStarted) {
      console.warn("[doom] joinMatch: engine already booted as", bootMode);
      return null;
    }
    if (!matchId) throw new Error("joinMatch: matchId required");
    const m = await net.joinMatch(matchId, routerPubkey, hostPeerId);
    if (!isLive()) return m;
    startEngine("join");
    return m;
  }

  function startEngine(mode: DoomMode): void {
    if (!isLive() || bootStarted) return;
    const controller = new AbortController();
    const isAborted = () => controller.signal.aborted;
    engineBoot = controller;
    const failed = (message: string) => {
      if (!isLive() || isAborted()) return;
      engineError.text(`Error: ${message}`).display("block");
      bootStarted = false;
      bootMode = null;
    };
    retirement.own(
      bootEngineWhenReady(mode)
        .then(async (policy) => {
          if (!isLive() || isAborted() || !policy) return;
          if (engineCanvas) {
            stage.remove(engineCanvas);
            engineCanvas.dispose();
          }
          engineError.display("none");
          // A canvas is a replaced element: insets alone leave it at its
          // backing size, so give it the stage's box explicitly.
          const canvas = new DoomInputCanvas()
            .display("block")
            .w(DOOM_FRAME_W)
            .h(DOOM_FRAME_H)
            .opaque()
            .pixelated()
            .tabIndex(0)
            .capturesInput()
            .keepFocused()
            .noOutline()
            .background(hex("#000"))
            .onRightClick(() => {});
          engineCanvas = canvas;
          stage.child(canvas);
          fitCanvas();
          const running = await startDoom(canvas, {
            arguments: policy.arguments,
            files: policy.files,
            socket: net.createGameSocket,
            signal: controller.signal,
            onFailure: failed,
          });
          if (!isLive() || isAborted()) {
            try {
              retirement.own(running.dispose());
            } catch (error) {
              cleanupFailures.push(error);
            }
            return;
          }
          engineSession = running;
        })
        .catch((error: unknown) => {
          failed(error instanceof Error ? error.message : String(error));
        }),
    );
  }

  // Begin live-listing matches while on the join sub-screen. The user can Back
  // out (stopJoinScan) without ever joining anything.
  async function startJoinScan(): Promise<void> {
    if (!isLive()) return;
    stopJoinScan();
    const revision = scanRevision;
    const isCurrent = () => isLive() && revision === scanRevision;

    status.text("Connecting…").foreground(hex("#eee")).opacity(0.7);

    let lobbyState: Pick<Awaited<ReturnType<typeof net.joinLobby>>, "listed">;
    try {
      lobbyState = await net.joinLobby();
    } catch (err) {
      if (!isCurrent()) return;
      const e = err as { code?: string; message?: string } | null;
      status
        .text("Offline (" + (e?.code || e?.message || "error") + ")")
        .foreground(hex("#d83b2c"));
      return;
    }

    if (!isCurrent()) return;
    status.text("Online — scanning for matches").foreground(hex("#79c46a")).opacity(1);

    let lastKey = "";
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    joinScanStop = () => {
      alive = false;
      clearTimeout(timer);
    };
    const tick = () => {
      if (!alive || !isCurrent() || stage.lifecycle !== "mounted") return;
      const entries = lobbyState.listed();
      const key = entries.map((m) => [m.matchId, m.hostPeerId, m.unproven].join(":")).join("|");
      if (key !== lastKey) {
        lastKey = key;
        renderMatches(entries);
      }
      timer = setTimeout(tick, 500);
    };
    tick();
  }

  function stopJoinScan(): void {
    scanRevision++;
    if (joinScanStop) {
      joinScanStop();
      joinScanStop = null;
    }
  }

  function renderMatches(entries: net.ListedMatch[]): void {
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
      let text = m.label;
      if (m.currentPlayers != null) {
        text +=
          "  (" + String(m.currentPlayers) + (m.maxPlayers ? "/" + String(m.maxPlayers) : "") + ")";
      }
      if (m.unproven) text += "  " + m.unproven;
      const row = new Box().text(text).padY(4).padX(8).align("left");
      if (m.unproven)
        row
          .opacity(0.5)
          .cursor("default")
          .tooltip("The computer that hosts this match has not proven whose it is.");
      else
        row
          .cursor("pointer")
          .hover(new Style().background(rgb(216, 59, 44, 0.25)))
          .onClick(() => onJoinPick(m));
      matchRows.push(row);
      matches.child(row);
    }
  }

  renderMatches([]);

  async function bootEngineWhenReady(
    mode: DoomMode,
  ): Promise<Omit<EngineSurfaceLoad, "url"> | null> {
    if (bootStarted) return null;
    bootStarted = true;
    bootMode = mode;
    // On any bail-out before the engine loads, reset the boot state. The
    // engine surface holds the emscripten slot while DOOM runs.
    let running = false;
    try {
      stopJoinScan();

      // Mode → chocolate-doom args. The -wss URL is a stub; net.ts's game socket
      // answers that URL with the match, so its address is never resolved.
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
          ? await readVfsTree(folder("games"), {
              filter: (rel: string) => rel.toLowerCase().endsWith(".wad"),
            }).catch((error: unknown) => {
              console.warn("[doom] Games folder WAD import failed:", error);
              return [];
            })
          : [];
      return { arguments: extraArgs, files: mode === "sp" ? userWads : undefined };
    } finally {
      if (!running) {
        bootStarted = false;
        bootMode = null;
      }
    }
  }

  function teardown(): Promise<void> {
    if (teardownCompletion) return teardownCompletion;
    const settle: { resolve?: () => void; reject?: (error: unknown) => void } = {};
    const receipt = new Promise<void>((resolve, reject) => {
      settle.resolve = resolve;
      settle.reject = reject;
    });
    teardownCompletion = receipt;
    const resolve = settle.resolve,
      reject = settle.reject;
    if (!resolve || !reject) throw new Error("DOOM teardown was not initialized");
    disposed = true;
    const failures: unknown[] = [];
    try {
      stopJoinScan();
    } catch (error) {
      failures.push(error);
    }
    const boot = engineBoot;
    engineBoot = null;
    try {
      boot?.abort();
    } catch (error) {
      failures.push(error);
    }
    const previous = engineSession;
    engineSession = null;
    const canvas = engineCanvas;
    engineCanvas = null;
    const finish = async () => {
      // Invoke the installed session immediately, preserving its receiver and
      // the original engine → canvas → lobby → match release order.
      try {
        await previous?.dispose();
      } catch (error) {
        failures.push(error);
      }
      try {
        canvas?.dispose();
      } catch (error) {
        failures.push(error);
      }
      while (returnedJobs.size) await Promise.allSettled(returnedJobs);
      try {
        await retirement.settled();
      } catch (error) {
        failures.push(error);
      }
      try {
        await net.leaveLobby();
      } catch (error) {
        failures.push(error);
      }
      try {
        await net.leaveMatch();
      } catch (error) {
        failures.push(error);
      }
      bootMode = null;
      bootStarted = false;
      failures.push(...cleanupFailures);
      if (failures.length === 1) throw failures[0];
      if (failures.length) throw new AggregateError(failures, "DOOM teardown failed");
    };
    finish().then(resolve, reject);
    return receipt;
  }

  return { showPicker, teardown };
}

function randomMatchId(): string {
  return Math.random().toString(36).slice(2, 10);
}
