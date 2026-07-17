// hearts-window.ts — the DOM-owning driver for Hearts. The toolkit view
// (view.ts) builds the menu-strip chrome and hands this file the empty board
// host element (via Widget.hostEl); everything genuinely DOM — the felt board,
// all the card/pile elements, the pointer interaction, the status/score/pass/
// match-over overlays — is created by hearts.ts (also a DOM-typed driver,
// registered separately) inside that host. Same seam as cam/machines/burst: a
// typed .ts driver reached from index.ts. DOM-typed: checked with the real
// `dom` lib by tsconfig.drivers.json (whose `files` list also exempts it from
// the no-DOM gate), zero `any` — the `.hostEl()` element is cast once at
// entry. The game logic, card-engine, history/persist/sfx integration all
// stay untouched.

import * as hearts from "./hearts.ts";
import { makeHistory } from "../../card-engine/history.ts";
import { play as sfx } from "../../card-engine/sfx.ts";
import { getState, setState, recordWin, recordLoss } from "../../card-engine/persist.ts";
import { GAME_ID } from "./store.ts";

// The classic style.css board rules, verbatim minus the `.hearts-app`/
// `.hearts-menu*` chrome (now toolkit widgets). Adopted into the window's
// shadow root (WeakSet-guarded so a re-show never re-adopts). The card/pile/
// overlay class names are produced by hearts.ts + card-engine, so the sheet
// has to travel with the driver.
const HEARTS_CSS = `
.hearts-board {
  position: relative;
  flex: 0 0 auto;
  overflow: hidden;
  background:
    radial-gradient(circle at 30% 20%, rgb(var(--c-accent) / 0.08), transparent 60%),
    radial-gradient(circle at 70% 80%, rgb(var(--c-accent) / 0.10), transparent 55%),
    rgb(var(--c-accent) / 0.05);
  padding: 14px;
  box-sizing: content-box;
}
.pile {
  position: absolute;
  box-sizing: border-box;
  border: 1px dashed rgb(var(--c-accent) / 0.35);
  border-radius: 4px;
  background: rgb(var(--c-accent) / 0.03);
}
.pile.pile-trick { border: none; background: transparent; }
.pile.pile-hand  { border: none; background: transparent; }
.pile-label {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-family: 'VT323', monospace;
  font-size: 26px;
  color: rgb(var(--c-fg) / 0.35);
  pointer-events: none;
}
.card {
  position: absolute;
  box-sizing: border-box;
  border: 1px solid rgb(20 30 60 / 0.55);
  border-radius: 4px;
  background: #fdfdfb;
  cursor: var(--cursor-pointer);
  font-family: 'Geist Mono', 'VT323', monospace;
  font-weight: 500;
  box-shadow: 0 1px 2px rgb(0 0 0 / 0.18);
  transition: box-shadow 0.12s ease;
  touch-action: none;
}
.hearts-board .pile { touch-action: none; }
.card.red    { color: #b8202a; }
.card.black  { color: #0d0f1a; }
.card.dragging { box-shadow: 0 6px 14px rgb(0 0 0 / 0.35); cursor: var(--cursor-grabbing); }
.card.selected { outline: 2px solid rgb(var(--c-accent) / 1); outline-offset: 1px; }
.card.covered { cursor: var(--cursor-default); }
.card.hearts-selected {
  outline: 2px solid rgb(var(--c-accent) / 0.9);
  outline-offset: 1px;
  transform: translateY(-8px);
  transition: transform 0.12s ease;
}
@media (prefers-color-scheme: dark) {
  .card { background: #efeee8; border-color: rgb(220 230 245 / 0.4); }
  .card.red { color: #c63a44; }
  .card.black { color: #0d0f1a; }
}
.card-corner {
  position: absolute;
  font-size: 11px;
  line-height: 1.05;
  text-align: center;
  white-space: pre-line;
  font-weight: 700;
  padding: 2px 3px 0;
}
.card-corner.tl { top: 0; left: 0; }
.card-corner.br { bottom: 0; right: 0; transform: rotate(180deg); transform-origin: center; }
.card-pip {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 28px;
  pointer-events: none;
}
.card.down { background: transparent; }
.card.down .card-back {
  position: absolute;
  inset: 2px;
  background:
    repeating-linear-gradient(45deg,
      rgb(var(--c-accent) / 0.55) 0 4px,
      rgb(var(--c-accent) / 0.85) 4px 8px),
    repeating-linear-gradient(-45deg,
      rgb(var(--c-accent) / 0.0) 0 6px,
      rgb(var(--c-accent) / 0.18) 6px 12px),
    rgb(var(--c-accent) / 0.6);
  border-radius: 3px;
}
.hearts-status {
  position: absolute;
  bottom: 6px;
  left: 50%;
  transform: translateX(-50%);
  font-family: 'VT323', monospace;
  font-size: 18px;
  color: rgb(var(--c-fg) / 0.9);
  pointer-events: none;
}
.hearts-pass-btn {
  position: absolute;
  top: 6px;
  left: 50%;
  transform: translateX(-50%);
  font-family: 'VT323', monospace;
  font-size: 16px;
  padding: 4px 16px;
  border: 1px solid rgb(var(--c-accent) / 0.6);
  background: rgb(var(--c-accent) / 0.18);
  color: rgb(var(--c-fg));
  cursor: var(--cursor-pointer);
}
.hearts-pass-btn:disabled { opacity: 0.45; cursor: var(--cursor-default); }
.hearts-match-over {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(0 0 0 / 0.35);
  z-index: 1500;
  backdrop-filter: blur(2px);
}
.hearts-match-card {
  min-width: 240px;
  padding: 18px 22px;
  background: var(--bg-window);
  border: 1px solid rgb(var(--c-accent) / 0.5);
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.4);
  font-family: 'VT323', monospace;
  color: rgb(var(--c-fg));
  text-align: center;
}
.hearts-match-card h2 {
  margin: 0 0 12px;
  font-family: 'Instrument Serif', serif;
  font-weight: 400;
  font-size: 30px;
  letter-spacing: 0.02em;
}
.hearts-match-row {
  display: grid;
  grid-template-columns: 24px 1fr auto;
  gap: 8px;
  padding: 4px 6px;
  font-size: 18px;
}
.hearts-match-row.winner {
  background: rgb(var(--c-accent) / 0.16);
  font-weight: 600;
}
.hearts-match-btn {
  margin-top: 14px;
  padding: 6px 18px;
  font-family: 'VT323', monospace;
  font-size: 16px;
  border: 1px solid rgb(var(--c-accent) / 0.6);
  background: rgb(var(--c-accent) / 0.18);
  color: rgb(var(--c-fg));
  cursor: var(--cursor-pointer);
}
.hearts-match-btn:hover { background: rgb(var(--c-accent) / 0.28); }
.hearts-score {
  position: absolute;
  top: 6px;
  right: 8px;
  font-family: 'VT323', monospace;
  font-size: 14px;
  color: rgb(var(--c-fg) / 0.8);
  display: flex;
  flex-direction: column;
  gap: 2px;
  text-align: right;
  pointer-events: none;
}
`;

const adoptedRoots = new WeakSet<Node>();
function adoptSheet(rootNode: ShadowRoot | Document | null): void {
  if (!rootNode || adoptedRoots.has(rootNode)) return;
  adoptedRoots.add(rootNode);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(HEARTS_CSS);
  rootNode.adoptedStyleSheets = [...rootNode.adoptedStyleSheets, sheet];
}

export interface HeartsDriver {
  newGame(): void;
  unmount(): void;
}

// Mount the Hearts game into `host` (the empty board Box handed over by the
// view) and return the driver. Mirrors the classic index.js wireUp: adopt the
// board sheet, size the board to the game's minimum, build the persist/history
// ctx, and mount hearts.ts.
export function createHeartsDriver(host: unknown): HeartsDriver {
  const el = host as HTMLElement;
  adoptSheet(el.getRootNode() as ShadowRoot | Document | null);
  el.className = "hearts-board";
  const w = hearts.MIN_W || 720;
  const h = hearts.MIN_H || 500;
  el.style.width = w + "px";
  el.style.height = h + "px";

  let handle: ReturnType<typeof hearts.mount> | null = null;

  function saveState(): void {
    if (!handle) return;
    try {
      setState(GAME_ID, handle.serialize());
    } catch (e) {
      console.warn("[hearts] serialize failed:", e);
    }
  }

  const ctx = {
    history: makeHistory(200),
    markDirty(): void {
      saveState();
    },
    onWin(): void {
      recordWin(GAME_ID);
    },
    onLose(): void {
      recordLoss(GAME_ID);
    },
    restore: getState(GAME_ID),
  };

  handle = hearts.mount(el, ctx);

  return {
    newGame(): void {
      if (!handle) return;
      handle.newGame();
      saveState();
      sfx("deal");
    },
    unmount(): void {
      try {
        handle?.unmount?.();
      } catch {
        /* ignore */
      }
      handle = null;
    },
  };
}
