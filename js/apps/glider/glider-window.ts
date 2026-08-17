// glider-window.ts — the DOM-FREE playfield driver for Glider (#627 Phase 3
// capability-host port). The toolkit view (view.ts) builds the chrome (New
// Game toolbar + ROOM/LIVES/SCORE statusbar) and hands this file the empty
// stage host element via `.hostEl()`; everything genuinely per-frame — the
// 512×342 1-bit canvas, the game-over/pause overlay, the physics step, the
// rAF loop, and the keyboard input — lives here, expressed entirely through
// `sdk/platform/dom.ts` + `canvas.ts`'s opaque handles (the `Host` methods
// `.mount`/`.adoptStyles`/`.addClass`, plus `asCanvas` and `onGlobalKeys`).
// No DOM type is named anywhere in this file — it's checked
// DOM-free by tsconfig.nodom.json, same gate as every other toolkit app. (It
// used to be a
// DOM-typed `tsconfig.drivers.json` driver, back when `.hostEl()` handed out
// a raw `HTMLElement` and keyup only had `document.addEventListener` to reach
// for; the capability-host primitives retired that need. Same shape as the
// Pinball toolkit port, `js/apps/pinball/pinball-window.ts`.)
//
// The game physics + render live unchanged in ./game.ts (createGame / stepGame
// / renderGame — which internally drive rooms.ts / entities.ts / sprites.ts) and
// ./sounds.ts (play); this file only wires them to the canvas + input + HUD.

import {
  onGlobalKeys,
  type Dispose,
  type Host,
  type KeySample,
} from "../../../sdk/platform/dom.ts";
import { createCanvas } from "../../../sdk/platform/canvas.ts";
import { Box, Label, keyframes, prefersDark } from "../../../sdk/gui/toolkit.ts";
import { createGame, stepGame, renderGame } from "./game.ts";
import { play as playFx } from "./sounds.ts";

const W = 512;
const H = 342;

const overlayPulse = keyframes("glider-overlay-pulse", {
  "0%, 100%": { opacity: "0.85" },
  "50%": { opacity: "1" },
});

export interface GliderKey {
  key: string;
  ctrl: boolean;
  meta: boolean;
  alt: boolean;
  inText: boolean;
}

export interface GliderSink {
  setRoom(text: string): void;
  setLives(text: string): void;
  setScore(text: string): void;
  /** True while the window is shown (not minimized/closed) — gates the loop. */
  isActive(): boolean;
}

export interface GliderDriver {
  onKeyDown(e: GliderKey): boolean;
  newGame(): void;
  start(): void;
  stop(): void;
}

export function createGliderDriver(host: Host, sink: GliderSink): GliderDriver {
  const stage = new Box().relative().w(W).h(H).bg("#000").mountInto(host);
  const canvasEl = createCanvas();
  canvasEl.style("display", "block");
  canvasEl.style("width", `${W}px`);
  canvasEl.style("height", `${H}px`);
  canvasEl.style("image-rendering", "pixelated");
  canvasEl.style("background", "#fff");
  stage.__deprecated_el.append(canvasEl.el);
  canvasEl.setBacking(W, H);
  const ctx = canvasEl.ctx();
  ctx.imageSmoothingEnabled = false;

  const overlay = new Box()
    .absolute()
    .inset()
    .flexCol()
    .items("center")
    .justify("center")
    .gap(10)
    .font("'VT323', monospace")
    .color("#fff")
    .textShadow("0 0 6px rgb(0 0 0 / 0.8)")
    .bg("rgb(0 0 0 / 0.55)")
    .align("center")
    .cursor("pointer")
    .display("none")
    .onClick(() => {
      if (!game) return;
      if (game.phase === "won" || game.phase === "lost") startNewGame();
      else if (paused) {
        paused = false;
        setOverlay(null);
      }
    });
  stage.child(overlay);

  let rafId: number | null = null;
  let lastT = 0;
  // Game state owned by ./game.ts; held so input handlers can flip
  // plane.facing directly.
  let game: ReturnType<typeof createGame> | null = null;
  // Pause is a host-side concept (the step is skipped) so game.ts stays
  // oblivious. Toggled via Escape.
  let paused = false;
  const input = { leftHeld: false, rightHeld: false };

  function setOverlay(title: string | null, sub?: string): void {
    overlay.clearChildren();
    if (!title) {
      overlay.display("none");
      return;
    }
    overlay
      .child(new Label().text(title).size(42).letterSpacing(0.04))
      .child(
        new Label()
          .text(sub ?? "")
          .size(18)
          .color("rgb(255 255 255 / 0.8)"),
      )
      .display("flex")
      .play(overlayPulse, { ms: 1600, loop: true, ease: "ease-in-out" });
  }

  function onPhaseChange(phase: string): void {
    if (phase === "won") {
      setOverlay("YOU MADE IT!", `Score: ${game?.score} · Click for new game`);
    } else if (phase === "lost") {
      setOverlay("GAME OVER", `Score: ${game?.score} · Click to play again`);
    }
  }

  function startNewGame(): void {
    game = createGame();
    paused = false;
    setOverlay(null);
    syncHud();
  }

  function syncHud(): void {
    if (!game) return;
    sink.setRoom(game.room?.label || "—");
    sink.setLives(String(game.lives ?? 3));
    sink.setScore(String(game.score ?? 0));
  }

  function onKeyDown(e: GliderKey): boolean {
    if (e.inText) return false;
    if (e.meta || e.ctrl || e.alt) return false;
    if (!game) return false;
    const k = e.key;
    if (k === "ArrowLeft") {
      input.leftHeld = true;
      game.plane.facing = -1;
      return true;
    }
    if (k === "ArrowRight") {
      input.rightHeld = true;
      game.plane.facing = +1;
      return true;
    }
    if (k === " " || k === "Spacebar") {
      if (game.phase === "playing") game.plane.facing = -game.plane.facing;
      return true;
    }
    if (k === "Escape") {
      if (game.phase === "won" || game.phase === "lost") {
        startNewGame();
      } else {
        paused = !paused;
        if (paused) setOverlay("PAUSED", "Esc to resume");
        else setOverlay(null);
      }
      return true;
    }
    return false;
  }

  // Global (window-wide, not element-focus-scoped) keyup — a thrust key
  // released while focus has moved elsewhere (Alt-tab, a click on another
  // window) must still clear its held-key flag, or it sticks "on" forever.
  // Down handling has no such concern (it goes through the arbitrated
  // `cx.chrome.onKey` in view.ts, which only fires while this window is
  // active), so only "up" samples are handled here.
  function onDocumentKeyUp(k: KeySample): void {
    if (k.kind !== "up") return;
    if (!sink.isActive()) return;
    if (k.key === "ArrowLeft") input.leftHeld = false;
    if (k.key === "ArrowRight") input.rightHeld = false;
  }

  function loop(now: number): void {
    rafId = requestAnimationFrame(loop);
    if (!sink.isActive()) {
      lastT = now;
      return;
    }
    const dt = now - lastT;
    lastT = now;
    if (!game) return;
    if (!paused) stepGame(game, dt, input, onPhaseChange, playFx);
    renderGame(game, ctx, W, H, prefersDark());
    syncHud();
  }

  let offGlobalKeyUp: Dispose | null = null;

  return {
    onKeyDown,
    newGame(): void {
      startNewGame();
    },
    start(): void {
      if (!game || game.phase === "won" || game.phase === "lost") startNewGame();
      if (rafId === null) {
        offGlobalKeyUp = onGlobalKeys(onDocumentKeyUp);
        lastT = performance.now();
        rafId = requestAnimationFrame(loop);
      }
    },
    stop(): void {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      offGlobalKeyUp?.();
      offGlobalKeyUp = null;
      input.leftHeld = input.rightHeld = false;
      paused = false;
      stage.dispose();
    },
  };
}
