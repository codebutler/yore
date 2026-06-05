// Mines (v2) — windowed Minesweeper, rewritten to the inert-spec model. Faithful
// port of v1's windowed variant (js/apps/mines/app.js + game.js): a Window with
// a New Game toolbar, a Canvas board, and a statusbar showing remaining mines /
// elapsed seconds / outcome. Pure logic lives in ./engine.ts; this file owns the
// Canvas draw (port of v1 render + drawPixelBomb/drawPixelFlag), click→cell
// mapping (projected clientX/Y − the Canvas controller's rect), the 1s timer
// (pc-os/time.interval), and theme-aware colors (pc-os/theme.isDark).
//
// Left-click reveals (first click is safe), right-click flags; clicking after a
// win/loss starts a new game. The board's Canvas draw READS a board-revision
// signal bumped after each move, so the reactive draw repaints on every move —
// the timer only re-renders the reactive statusbar, not the board.
import { Window, Box, Text, Button, Canvas, Statusbar, Icon } from "pc-ui";
import type { BoxHandle, DrawSurface } from "pc-ui";
import { createSignal, createEffect, onCleanup } from "solid";
import { interval, now } from "pc-os/time";
import { isDark } from "pc-os/theme";
import { pushWindowHandler, isTextInput, type KeyEvent } from "pc-os/keyboard";
import { quit } from "pc-os/lifecycle";
import { createMinesEngine, type MinesState, type MinePhase } from "./engine.ts";

// Title + the derived singleton instanceKey the keyboard broker routes to.
const TITLE = "Mines";
const WIN_KEY = `singleton:${TITLE}`;

const COLS = 16;
const ROWS = 12;
const CELL = 40;
const BW = COLS * CELL; // 640
const BH = ROWS * CELL; // 480

// ── Canvas draw (port of v1 game.js render + glyphs) ─────────────────────────
const NUMBER_COLORS_LIGHT = [
  "", "rgb(31, 95, 191)", "rgb(47, 138, 58)", "rgb(201, 48, 48)", "rgb(91, 42, 140)",
  "rgb(138, 58, 31)", "rgb(42, 140, 140)", "rgb(20, 30, 50)", "rgb(80, 80, 90)",
];
const NUMBER_COLORS_DARK = [
  "", "rgb(122, 180, 255)", "rgb(111, 208, 120)", "rgb(255, 133, 133)", "rgb(195, 155, 255)",
  "rgb(255, 174, 124)", "rgb(123, 228, 228)", "rgb(225, 235, 250)", "rgb(170, 180, 200)",
];

function pixelArt(ctx: DrawSurface, cx: number, cy: number, size: number, color: string, rects: number[][]): void {
  ctx.fillStyle = color;
  const s = size / 24;
  const x0 = cx - size / 2;
  const y0 = cy - size / 2;
  for (const [x, y, w, h] of rects) ctx.fillRect(x0 + x * s, y0 + y * s, w * s, h * s);
}
const BOMB_RECTS = [[8, 8, 8, 2], [8, 18, 8, 2], [6, 10, 2, 8], [16, 10, 2, 8], [8, 10, 8, 8], [13, 6, 2, 2], [14, 4, 2, 2], [16, 2, 2, 2], [18, 0, 2, 2]];
const FLAG_RECTS = [[4, 2, 2, 20], [4, 4, 16, 2], [16, 6, 2, 2], [14, 8, 2, 2], [16, 10, 2, 2], [4, 12, 16, 2]];

function drawBoard(ctx: DrawSurface, state: MinesState, secs: number): void {
  const dark = isDark();
  const numberColors = dark ? NUMBER_COLORS_DARK : NUMBER_COLORS_LIGHT;
  const unrevealedFill = dark ? "rgba(120, 180, 255, 0.10)" : "rgba(50, 95, 175, 0.07)";
  const unrevealedStroke = dark ? "rgba(120, 180, 255, 0.22)" : "rgba(50, 95, 175, 0.18)";
  const revealedFill = dark ? "rgba(120, 180, 255, 0.03)" : "rgba(50, 95, 175, 0.025)";
  const flagColor = dark ? "rgba(255, 133, 133, 0.95)" : "rgba(201, 48, 48, 0.9)";
  const mineHitFill = "rgba(201, 48, 48, 0.85)";
  const textColor = dark ? "rgba(200, 225, 255, 0.95)" : "rgba(40, 60, 120, 0.9)";

  ctx.clearRect(0, 0, BW, BH);
  const idx = (c: number, r: number): number => r * COLS + c;
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const cell = state.cells[idx(c, r)];
      const x = c * CELL;
      const y = r * CELL;
      if (cell.revealed) {
        if (cell.mine) {
          ctx.fillStyle = idx(c, r) === state.losingIdx ? mineHitFill : unrevealedFill;
          ctx.fillRect(x, y, CELL, CELL);
          pixelArt(ctx, x + CELL / 2, y + CELL / 2, 22, textColor, BOMB_RECTS);
        } else {
          ctx.fillStyle = revealedFill;
          ctx.fillRect(x, y, CELL, CELL);
          if (cell.n > 0) {
            ctx.fillStyle = numberColors[cell.n];
            ctx.font = '700 22px "VT323", monospace';
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(String(cell.n), x + CELL / 2, y + CELL / 2);
          }
        }
      } else {
        ctx.fillStyle = unrevealedFill;
        ctx.fillRect(x, y, CELL, CELL);
        ctx.strokeStyle = unrevealedStroke;
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, CELL - 1, CELL - 1);
        if (cell.flagged) pixelArt(ctx, x + CELL / 2, y + CELL / 2, 22, flagColor, FLAG_RECTS);
      }
    }
  }

  if (state.phase === "won" || state.phase === "lost") {
    ctx.fillStyle = dark ? "rgba(0, 0, 0, 0.55)" : "rgba(255, 255, 255, 0.55)";
    ctx.fillRect(0, 0, BW, BH);
    ctx.fillStyle = textColor;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = '64px "VT323", monospace';
    ctx.fillText(state.phase === "won" ? "CLEARED!" : "BOOM", BW / 2, BH / 2 - 30);
    ctx.font = '24px "VT323", monospace';
    ctx.fillText(`Time: ${secs}s`, BW / 2, BH / 2 + 16);
    ctx.font = '20px "VT323", monospace';
    ctx.fillText("Click to play again", BW / 2, BH / 2 + 56);
  }
}

const TOOLBAR_STYLE = {
  display: "flex",
  alignItems: "center",
  gap: "8px",
  padding: "4px 6px",
  flex: "0 0 auto",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.25)",
};
const STAT_STYLE = { display: "inline-flex", alignItems: "center", gap: "4px", fontVariantNumeric: "tabular-nums" };

export function App() {
  const eng = createMinesEngine(COLS, ROWS, 0.12);
  const [remaining, setRemaining] = createSignal<number>(eng.remaining());
  const [secs, setSecs] = createSignal<number>(0);
  const [phase, setPhase] = createSignal<MinePhase>("fresh");
  // Board-revision signal: the engine mutates eng.state IN PLACE, so the draw
  // can't subscribe to it structurally. The draw READS boardRev(); sync() bumps
  // it after each move, re-running the reactive draw. The timer does NOT bump it
  // (the board only repaints on a move, not per second — matches v1).
  const [boardRev, setBoardRev] = createSignal<number>(0);
  let startMs = 0;
  // Plain seconds counter for the win/loss overlay's "Time: Ns". The draw reads
  // it at the moment boardRev bumps (the resolving move); the 1s timer updates
  // it but does NOT trigger a board repaint, so it must stay a plain value (not
  // a signal) — a signal read here would re-subscribe the board draw to the tick.
  let curSecs = 0;
  let ctl: BoxHandle | null = null;

  const sync = (): void => {
    setRemaining(eng.remaining());
    setPhase(eng.state.phase);
    setBoardRev((n) => n + 1);
  };

  const cellAt = (clientX: number, clientY: number): { c: number; r: number } | null => {
    if (!ctl) return null;
    const rect = ctl.getBoundingClientRect();
    const c = Math.floor((clientX - rect.left) / CELL);
    const r = Math.floor((clientY - rect.top) / CELL);
    if (c < 0 || c >= COLS || r < 0 || r >= ROWS) return null;
    return { c, r };
  };

  const onReveal = (e: MouseEvent): void => {
    if (eng.state.phase === "won" || eng.state.phase === "lost") {
      newGame();
      return;
    }
    const hit = cellAt(e.clientX, e.clientY);
    if (!hit) return;
    const wasFresh = eng.state.phase === "fresh";
    eng.revealAt(hit.c, hit.r);
    if (wasFresh && eng.state.phase === "playing") startMs = now();
    sync();
  };

  const onFlag = (e: MouseEvent): void => {
    e.preventDefault();
    const hit = cellAt(e.clientX, e.clientY);
    if (!hit) return;
    eng.flagAt(hit.c, hit.r);
    sync();
  };

  function newGame(): void {
    eng.reset();
    startMs = 0;
    curSecs = 0;
    setSecs(0);
    sync();
  }

  // Physical keyboard (v1 game.js host.registerKeyHandler): 'R'/'r' restarts,
  // Escape quits the window (pc-os/lifecycle.quit → closes this app's window).
  // Routed through the keyboard broker for THIS window (the Window sets
  // captureKeyboard; WIN_KEY is its singleton instanceKey). Return true to consume.
  const onKey = (e: KeyEvent): boolean => {
    if (isTextInput(e)) return false;
    if (e.key === "r" || e.key === "R") { newGame(); return true; }
    if (e.key === "Escape") { quit(); return true; }
    return false;
  };
  const offKey = pushWindowHandler(WIN_KEY, onKey);
  onCleanup(offKey);

  // 1s clock — only advances while playing; the timer re-renders the statusbar,
  // not the board (no redraw per tick).
  createEffect(() => {
    const stop = interval(1000, () => {
      if (eng.state.phase === "playing" && startMs) {
        curSecs = Math.min(999, Math.floor((now() - startMs) / 1000));
        setSecs(curSecs);
      }
    });
    onCleanup(stop);
  });

  const pad3 = (n: number): string => String(n).padStart(3, "0");
  const stateLabel = (): string => {
    const p = phase();
    return p === "won" ? "CLEARED" : p === "lost" ? "BOOM" : "";
  };
  return (
    <Window title={TITLE} width={BW + 16} height={BH + 92} singleton captureKeyboard>
      <Box style={{ display: "flex", flexDirection: "column", height: "100%" }}>
        <Box style={TOOLBAR_STYLE}>
          <Button variant="default" size="sm" onClick={newGame}>
            New Game
          </Button>
        </Box>
        <Box style={{ flex: "1 1 auto", display: "flex", justifyContent: "center", alignItems: "center", padding: "4px", minHeight: 0 }}>
          <Canvas
            width={BW}
            height={BH}
            draw={(ctx: DrawSurface) => { boardRev(); drawBoard(ctx, eng.state, curSecs); }}
            controllerRef={(c: BoxHandle) => {
              ctl = c;
            }}
            onClick={onReveal}
            onContextMenu={onFlag}
            style={{ display: "block", cursor: "var(--cursor-pointer)" }}
          />
        </Box>
        <Statusbar selectable>
          <Box style={{ display: "flex", alignItems: "center", gap: "12px", width: "100%" }}>
            <Box style={STAT_STYLE}>
              <Icon name="px-bomb" size={14} />
              <Text data-mines-remaining="">{() => pad3(remaining())}</Text>
            </Box>
            <Box style={STAT_STYLE}>
              <Icon name="px-clock" size={14} />
              <Text data-mines-timer="">{() => pad3(secs())}</Text>
            </Box>
            <Box style={{ flex: "1 1 auto" }} />
            <Text data-mines-state="">{() => stateLabel()}</Text>
          </Box>
        </Statusbar>
      </Box>
    </Window>
  );
}
