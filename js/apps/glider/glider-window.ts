// glider-window.ts — the DOM-owning driver for Glider. The toolkit view
// (view.ts) builds the chrome (New Game toolbar + ROOM/LIVES/SCORE statusbar)
// and hands this file the empty stage host element via `.hostEl()`; everything
// genuinely DOM or per-frame — the 512×342 1-bit canvas, the game-over/pause
// overlay, the physics step, the rAF loop, and the keyboard input — lives here.
// Same seam as pinball-window.ts / cam-window.ts: a typed `.ts` driver reached
// from index.ts. DOM-typed: checked with the real `dom` lib by
// tsconfig.drivers.json (whose `files` list also exempts it from the no-DOM
// gate), zero `any` — the `.hostEl()` element is cast once at entry.
//
// The game physics + render live unchanged in ./game.js (createGame / stepGame
// / renderGame — which internally drive rooms.js / entities.js / sprites.js) and
// ./sounds.js (play); this file only wires them to the canvas + input + HUD.

import { createGame, stepGame, renderGame } from "./game.js";
import { play as playFx } from "./sounds.js";

const W = 512;
const H = 342;

// The classic style.css stage/canvas/overlay rules, verbatim (bare selectors —
// the shadow root is the scope). Adopted into the host's root once per root.
const STAGE_CSS = `
@keyframes glider-overlay-pulse {
  0%, 100% { opacity: 0.85; }
  50%      { opacity: 1;    }
}
.glider-stage {
  position: relative;
  width: 512px;
  height: 342px;
  background: #000;
}
.glider-canvas {
  display: block;
  width: 512px;
  height: 342px;
  image-rendering: pixelated;
  image-rendering: crisp-edges;
  background: #fff;
}
.glider-overlay {
  position: absolute;
  inset: 0;
  display: none;
  align-items: center;
  justify-content: center;
  flex-direction: column;
  gap: 10px;
  font-family: 'VT323', monospace;
  color: #fff;
  text-shadow: 0 0 6px rgb(0 0 0 / 0.8);
  background: rgb(0 0 0 / 0.55);
  text-align: center;
  cursor: var(--cursor-pointer);
}
.glider-overlay.is-visible {
  display: flex;
  animation: glider-overlay-pulse 1.6s ease-in-out infinite;
}
.glider-overlay .glider-overlay-title {
  font-size: 42px;
  letter-spacing: 0.04em;
}
.glider-overlay .glider-overlay-sub {
  font-size: 18px;
  color: rgb(255 255 255 / 0.8);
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

export function createGliderDriver(host: unknown, sink: GliderSink): GliderDriver {
  const stage = host as HTMLElement;
  ensureStyles(stage.getRootNode() as ShadowRoot | Document | null);
  stage.className = "glider-stage";

  const canvas = document.createElement("canvas");
  canvas.className = "glider-canvas";
  canvas.width = W;
  canvas.height = H;
  const overlayEl = document.createElement("div");
  overlayEl.className = "glider-overlay";
  stage.appendChild(canvas);
  stage.appendChild(overlayEl);
  const ctx = canvas.getContext("2d");
  if (ctx) ctx.imageSmoothingEnabled = false;

  let rafId: number | null = null;
  let lastT = 0;
  // Game state owned by ./game.js; held so input handlers can flip
  // plane.facing directly.
  let game: ReturnType<typeof createGame> | null = null;
  // Pause is a host-side concept (the step is skipped) so game.js stays
  // oblivious. Toggled via Escape.
  let paused = false;
  const input = { leftHeld: false, rightHeld: false };

  function isDarkMode(): boolean {
    return !!(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  }

  function setOverlay(title: string | null, sub?: string): void {
    while (overlayEl.firstChild) overlayEl.removeChild(overlayEl.firstChild);
    if (!title) {
      overlayEl.classList.remove("is-visible");
      return;
    }
    const t = document.createElement("div");
    t.className = "glider-overlay-title";
    t.textContent = title;
    const s = document.createElement("div");
    s.className = "glider-overlay-sub";
    s.textContent = sub ?? "";
    overlayEl.appendChild(t);
    overlayEl.appendChild(s);
    overlayEl.classList.add("is-visible");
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

  function onOverlayClick(): void {
    if (!game) return;
    if (game.phase === "won" || game.phase === "lost") startNewGame();
    else if (paused) {
      paused = false;
      setOverlay(null);
    }
  }
  overlayEl.addEventListener("click", onOverlayClick);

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

  function onDocumentKeyUp(e: KeyboardEvent): void {
    if (!sink.isActive()) return;
    const k = e.key;
    if (k === "ArrowLeft") input.leftHeld = false;
    if (k === "ArrowRight") input.rightHeld = false;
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
    renderGame(game, ctx!, W, H, isDarkMode());
    syncHud();
  }

  return {
    onKeyDown,
    newGame(): void {
      startNewGame();
    },
    start(): void {
      if (!game || game.phase === "won" || game.phase === "lost") startNewGame();
      if (rafId === null) {
        document.addEventListener("keyup", onDocumentKeyUp, true);
        lastT = performance.now();
        rafId = requestAnimationFrame(loop);
      }
    },
    stop(): void {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      document.removeEventListener("keyup", onDocumentKeyUp, true);
      input.leftHeld = input.rightHeld = false;
      paused = false;
    },
  };
}
