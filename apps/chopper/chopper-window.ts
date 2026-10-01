// Chopper's retained driver. Game state, AI, networking, audio, and scene
// emission remain here; every visible surface and input mechanic is a
// semantic retained widget owned by view.ts.

import { getProc } from "../../sdk/system/apps.ts";
import { createGame, WORLD_H, WORLD_W } from "./game.ts";
import { createAI } from "./ai.ts";
import { renderFrame, createTheme, renderRadar, type ChopperTheme } from "./render.ts";
import { attachInput, type ChopperInput } from "./input.ts";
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
import type { ChopperMenuAction, ChopperView } from "./view.ts";
import { accentColor, foregroundColor } from "../../sdk/gui/toolkit.ts";
import {
  canvasClientBox,
  canvasScene,
  colorPaint,
  fitCanvasBacking,
} from "../../sdk/gui/canvas-surface.ts";

const STATE_HZ = 20;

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
  input(side: string, packet: unknown): void;
  tick(dt: number): void;
  serialize(): unknown;
  applySnapshot(snapshot: unknown): void;
  queueOrder(side: string, unit: string | undefined): void;
  launchSmartMissile(side: string): void;
}

interface ChopperAI {
  tick(dt: number): void;
}

interface ChopperAlerts {
  push(alert: string): void;
  tick(now: number): void;
}

export interface ChopperDriverOptions {
  onClose(): void;
  isVisible(): boolean;
}

export interface ChopperDriver {
  stop(): void;
}

const newGame = (options: { difficulty: string }) => createGame(options) as unknown as ChopperGame;
const newAI = (game: ChopperGame, difficulty: string) =>
  createAI(game as never, difficulty) as unknown as ChopperAI;

export function createChopperDriver(
  view: ChopperView,
  options: ChopperDriverOptions,
): ChopperDriver {
  const proc = getProc("chopper");
  const initialCanvas = fitCanvasBacking(view.battlefield);
  fitCanvasBacking(view.radar);
  const canvasSize = { w: initialCanvas.width, h: initialCanvas.height };
  const camera = {
    x: 0,
    y: 0,
    w: initialCanvas.width,
    h: initialCanvas.height * (WORLD_H / 360),
  };
  let game: ChopperGame | null = null;
  let ai: ChopperAI | null = null;
  let input: ChopperInput | null = null;
  let alerts: ChopperAlerts | null = null;
  let theme: ChopperTheme | null = null;
  let cancelScheduledFrame: (() => void) | null = null;
  let lastT = 0;
  let paused = false;
  let currentDifficulty = "armor-alley";
  let overlayVisible = false;
  let stopped = false;

  let match: { role: "host" | "joiner" } | null = null;
  let inputSubscription: (() => void) | null = null;
  let stateSubscription: (() => void) | null = null;
  let peerLeftSubscription: (() => void) | null = null;
  let lastStateSentMs = 0;
  let gameStartAt = 0;
  let rematchTimeoutId: ReturnType<typeof setTimeout> | null = null;
  let rematchWatchId: ReturnType<typeof setInterval> | null = null;

  view.battlefield.onResize(({ width, height }) => {
    canvasSize.w = Math.max(1, Math.round(width));
    canvasSize.h = Math.max(1, Math.round(height));
    camera.w = canvasSize.w;
    camera.h = canvasSize.h * (WORLD_H / 360);
  });

  function openMenu(initial = false): void {
    view.showMenu(initial ? "CHOPPER" : "PAUSED", !initial);
    paused = true;
  }

  function closeMenu(): void {
    view.hideMenu();
    paused = false;
  }

  function togglePause(): void {
    if (match) return;
    if (paused) closeMenu();
    else openMenu(false);
  }

  function setPauseButtonVisibility(): void {
    view.setPauseVisible(!match);
  }

  function renderMute(): void {
    view.setMute(sound.isMuted());
  }

  function toggleMute(): void {
    sound.setMuted(!sound.isMuted());
    renderMute();
  }

  function queueOrder(unit: string): void {
    game?.queueOrder("player", unit);
    refreshOrderPanel();
  }

  function refreshOrderPanel(viewSide = "player"): void {
    view.setOrderFunds(game?.state.funds[viewSide] ?? 0);
  }

  async function handleMenuAction(action: ChopperMenuAction): Promise<void> {
    if (action === "resume") {
      closeMenu();
      return;
    }
    if (action === "quit") {
      closeMenu();
      options.onClose();
      return;
    }
    const difficulty = action.slice(4);
    if (difficulty === "net-battle") {
      if (match) endMatch();
      closeMenu();
      const result = await openLobby(view.lobby);
      if (result.kind === "cancel") {
        leaveLobby();
        openMenu(true);
        return;
      }
      if (result.kind === "host") {
        const hosted = await hostMatch();
        view.showMenu(`Hosting ${hosted.matchId} — waiting for opponent…`, false);
        paused = true;
        const off = onPeerJoined(async () => {
          off();
          view.hideMenu();
          view.lobby.setVisible(false);
          paused = false;
          await startMatchGame("host");
        });
        return;
      }
      await joinMatch(result.matchId);
      view.lobby.setVisible(false);
      await startMatchGame("joiner");
      return;
    }
    closeMenu();
    if (match) endMatch();
    currentDifficulty = difficulty;
    hideOverlay();
    game = newGame({ difficulty });
    ai = newAI(game, difficulty);
  }

  function updateStatusbar(viewSide = "player"): void {
    const current = game;
    if (!current) return;
    const helicopter = current.state.helicopters.find((value) => value.side === viewSide);
    if (!helicopter) return;
    const base = current.state.bases.find((value) => value.side === viewSide);
    view.setStatus({
      hp: helicopter.hp,
      fuel: helicopter.fuel,
      ammo: `${Math.floor(helicopter.ammo.gun)} / ${Math.floor(helicopter.ammo.bomb)} / ${Math.floor(helicopter.ammo.missile)}`,
      baseHp: String(Math.max(0, Math.floor(base?.hp ?? 0))),
    });
    view.setFunds(current.state.funds[viewSide] ?? 0);
    refreshOrderPanel(viewSide);
  }

  function updateCamera(viewSide = "player"): void {
    const helicopter = game?.state.helicopters.find((value) => value.side === viewSide);
    if (!helicopter) return;
    camera.x = Math.max(0, Math.min(WORLD_W - camera.w, helicopter.x - camera.w / 2));
  }

  function hideOverlay(): void {
    overlayVisible = false;
    view.hideOverlay();
  }

  function showGameOverOverlay(won: boolean): void {
    overlayVisible = true;
    view.showSoloResult(won, restart);
  }

  function restart(): void {
    hideOverlay();
    if (match) {
      endMatch();
      currentDifficulty = "armor-alley";
    }
    game = newGame({ difficulty: currentDifficulty });
    ai = newAI(game, currentDifficulty);
  }

  async function startMatchGame(role: "host" | "joiner"): Promise<void> {
    inputSubscription?.();
    inputSubscription = null;
    stateSubscription?.();
    stateSubscription = null;
    peerLeftSubscription?.();
    peerLeftSubscription = null;
    clearRematchTimers();

    match = { role };
    setPauseButtonVisibility();
    hideOverlay();
    currentDifficulty = "net-battle";
    game = newGame({ difficulty: "net-battle" });
    ai = null;
    lastStateSentMs = 0;
    if (role === "host") {
      inputSubscription = onInput((packet: unknown) => {
        if (!game) return;
        if (packet && (packet as { rematch?: boolean }).rematch === true) {
          game.state.joinerRematchVote = true;
        } else {
          game.input("enemy", packet);
        }
      });
    } else {
      stateSubscription = onState((snapshot: unknown) => game?.applySnapshot(snapshot));
    }
    peerLeftSubscription = onPeerLeft(() => {
      if (!game) return;
      const side = role === "joiner" ? "enemy" : "player";
      game.state.over = side;
      game.state.alerts.push("Opponent disconnected");
    });
    runCountdown();
  }

  function runCountdown(): void {
    gameStartAt = performance.now() + 3200;
    const steps = ["3", "2", "1", "GO!"];
    const showStep = (index: number): void => {
      if (stopped) return;
      if (index >= steps.length) {
        hideOverlay();
        return;
      }
      overlayVisible = true;
      view.showCountdown(steps[index]);
      setTimeout(() => showStep(index + 1), 800);
    };
    showStep(0);
  }

  function showMatchGameOverOverlay(won: boolean): void {
    overlayVisible = true;
    view.showMatchResult(won, onClickRematch, onClickExitMatch);
    rematchTimeoutId = setTimeout(() => {
      rematchTimeoutId = null;
      if (rematchWatchId) {
        clearInterval(rematchWatchId);
        rematchWatchId = null;
      }
      const voted =
        match?.role === "host" ? !!game?.state.hostRematchVote : !!game?.state.joinerRematchVote;
      view.setRematchState(voted, "Rematch window closed.");
    }, 10_000);
    rematchWatchId = setInterval(() => {
      if (!game || !match) return;
      if (match.role === "host") {
        if (game.state.hostRematchVote && game.state.joinerRematchVote) {
          clearRematchTimers();
          void startMatchGame("host");
        }
      } else if (!game.state.over) {
        clearRematchTimers();
        hideOverlay();
        runCountdown();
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
    if (!game || !match || (!rematchTimeoutId && !rematchWatchId)) return;
    const mine =
      match.role === "host" ? !!game.state.hostRematchVote : !!game.state.joinerRematchVote;
    const other =
      match.role === "host" ? !!game.state.joinerRematchVote : !!game.state.hostRematchVote;
    const text = mine
      ? other
        ? "Restarting…"
        : "Waiting for opponent…"
      : other
        ? "Opponent wants a rematch."
        : "";
    view.setRematchState(mine, text);
  }

  function onClickRematch(): void {
    if (!game || !match) return;
    if (match.role === "host") game.state.hostRematchVote = true;
    else {
      game.state.joinerRematchVote = true;
      sendInput({ rematch: true });
    }
  }

  function onClickExitMatch(): void {
    clearRematchTimers();
    hideOverlay();
    endMatch();
    currentDifficulty = "armor-alley";
    game = newGame({ difficulty: currentDifficulty });
    ai = newAI(game, currentDifficulty);
    openMenu(true);
  }

  function endMatch(): void {
    inputSubscription?.();
    inputSubscription = null;
    stateSubscription?.();
    stateSubscription = null;
    peerLeftSubscription?.();
    peerLeftSubscription = null;
    clearRematchTimers();
    leaveMatch();
    match = null;
    setPauseButtonVisibility();
  }

  function startLoop(): void {
    if (cancelScheduledFrame !== null) return;
    lastT = performance.now();
    const tick = (now: number): void => {
      cancelScheduledFrame = proc.scheduleFrame(tick);
      if (!options.isVisible()) {
        lastT = now;
        return;
      }
      const current = game;
      if (!current) return;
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
      if (match) {
        if (match.role === "host") {
          if (inputPacket && !counting) current.input("player", inputPacket);
          if (!counting) {
            current.tick(dt);
            lastStateSentMs += dt;
            if (lastStateSentMs >= 1000 / STATE_HZ) {
              lastStateSentMs = 0;
              sendState(current.serialize());
            }
          }
        } else if (inputPacket && !counting) {
          sendInput(inputPacket);
        }
      } else {
        if (inputPacket) current.input("player", inputPacket);
        if (!paused) {
          ai?.tick(dt);
          current.tick(dt);
        }
      }

      const viewSide = match?.role === "joiner" ? "enemy" : "player";
      updateCamera(viewSide);
      if (!theme) return;
      canvasScene(
        view.battlefield,
        renderFrame(current as never, camera, theme, viewSide, canvasSize.w, canvasSize.h),
        canvasSize.w,
        canvasSize.h,
      );
      canvasScene(
        view.radar,
        renderRadar(
          current as never,
          camera,
          theme,
          viewSide,
          canvasClientBox(view.radar).width,
          canvasClientBox(view.radar).height,
        ),
        canvasClientBox(view.radar).width,
        canvasClientBox(view.radar).height,
      );
      updateStatusbar(viewSide);
      for (const alert of current.state.alerts) alerts?.push(alert);
      current.state.alerts.length = 0;
      alerts?.tick(now);
      const helicopter = current.state.helicopters.find((value) => value.side === viewSide);
      if (helicopter?.alive) {
        sound.startRotor();
        sound.setRotorIntensity(Math.min(1, Math.hypot(helicopter.vx, helicopter.vy) * 4));
      } else {
        sound.stopRotor();
      }
      for (const effect of current.state.sfx) {
        const play = (sound as unknown as Record<string, unknown>)[effect];
        if (typeof play === "function") play();
      }
      current.state.sfx.length = 0;
      if (current.state.over && !overlayVisible) {
        const won = current.state.over === viewSide;
        if (match) showMatchGameOverOverlay(won);
        else showGameOverOverlay(won);
      }
      if (match && current.state.over && overlayVisible) refreshRematchVoteUI();
    };
    cancelScheduledFrame = proc.scheduleFrame(tick);
  }

  function stopLoop(): void {
    if (cancelScheduledFrame === null) return;
    cancelScheduledFrame();
    cancelScheduledFrame = null;
  }

  alerts = createAlerts((text) => view.setAlert(text), { onPush: () => sound.pip() });
  game = newGame({ difficulty: currentDifficulty });
  ai = newAI(game, currentDifficulty);
  theme = createTheme(colorPaint(foregroundColor()), colorPaint(accentColor()));

  input = attachInput(view.battlefield, {
    getCamera: () => camera,
    getCanvasSize: () => ({ cw: canvasSize.w, ch: canvasSize.h }),
    onMissileLaunch: () => game?.launchSmartMissile("player"),
    onOrderToggle: (open) => {
      view.setOrderPanelVisible(open);
      if (open) refreshOrderPanel();
    },
    onOrderUnit: queueOrder,
    onPauseToggle: togglePause,
  });
  view.root.onKey((key) => {
    if (input?.handleKey(key) ?? false) key.consume();
  });
  view.setActions({
    onMenuAction: handleMenuAction,
    onOpenMenu: () => openMenu(true),
    onPause: togglePause,
    onMute: toggleMute,
    onOrder: queueOrder,
  });
  view.setPauseVisible(true);
  renderMute();
  openMenu(true);

  proc.registerTeardown(() => sound.stopRotor());
  proc.registerTeardown(() => {
    if (match) {
      leaveMatch();
      leaveLobby();
    }
  });
  proc.registerTeardown(() => {
    input?.teardown();
    input = null;
  });
  startLoop();

  return {
    stop(): void {
      if (stopped) return;
      stopped = true;
      stopLoop();
      sound.stopRotor();
      input?.teardown();
      input = null;
      if (match) endMatch();
      clearRematchTimers();
      game = null;
      ai = null;
    },
  };
}
