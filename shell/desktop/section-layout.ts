// Pure desktop-icon section geometry. No DOM / storage imports so it
// loads cleanly headless under `bun test`.
//
// Coordinate model matches the desktop renderer: every position is
// { x, y } where x = offset from the working area's RIGHT edge and
// y = offset from its TOP edge (icons anchor top-right). A larger x
// moves an icon LEFT; a larger y moves it DOWN.
//
// The desktop has two fixed sections; icons never move between them:
//   main  — on desktop, anchored top-right and auto-flows column-major down
//            and left; on mobile, arranges icons in a phone-friendly
//            left-to-right 4-column grid (wider on landscape phones) using
//            the same { x, y } right-offset coordinate model.
//   trash — a reserved band one cell tall along the bottom edge, holding
//            the Trash at bottom-right. Nothing else may be dropped or
//            flowed into it.
//
// `clampToMain` keeps free/dragged positions out of the trash band (and
// on-screen); `nextFreeSlot` places unplaced icons. Both read the band from
// `trashBandTop`, so shrinking the viewport pushes the boundary up and makes
// the main section wrap cleanly rather than colliding with the Trash.

import { isMobile } from "../../sdk/system/environment/internal/mobile.ts";

export const MARGIN = 40; // gap from the working-area top/right edges (desktop)
export const MOBILE_MARGIN = 12; // compact gap from working-area edges (mobile)
export const COL_W = 96; // horizontal pitch between columns (desktop)
export const ROW_H = 80; // vertical pitch between icons in a column
export const ICON_W = 88; // icon box width (matches shell-styles.ts's DESKTOP_CSS)
export const ICON_H = 80; // icon box height (approx; used for clamping)

export interface LayoutModeOptions {
  readonly mobile?: boolean;
}

function useMobileLayout(options?: LayoutModeOptions): boolean {
  return options?.mobile ?? isMobile();
}

function marginFor(options?: LayoutModeOptions): number {
  return useMobileLayout(options) ? MOBILE_MARGIN : MARGIN;
}

function mobileGridMetrics(area: { width: number }) {
  const cols =
    area.width >= 560
      ? Math.max(4, Math.floor((area.width - MOBILE_MARGIN * 2) / COL_W))
      : Math.max(1, Math.min(4, Math.floor(area.width / ICON_W)));
  const minTotalW = cols * ICON_W;
  const marginX = Math.max(0, Math.min(MOBILE_MARGIN, Math.floor((area.width - minTotalW) / 2)));
  const usableW = Math.max(ICON_W, area.width - marginX * 2);
  const pitchX = cols > 1 ? Math.floor((usableW - ICON_W) / (cols - 1)) : ICON_W;
  const gridW = ICON_W + (cols - 1) * pitchX;
  const startLeft = Math.max(0, Math.floor((area.width - gridW) / 2));
  return { cols, marginX, pitchX, startLeft };
}

function mobileCellPosition(
  col: number,
  row: number,
  area: { width: number },
): { x: number; y: number } {
  const { cols, pitchX, startLeft } = mobileGridMetrics(area);
  const clampedCol = Math.max(0, Math.min(cols - 1, col));
  const left = startLeft + clampedCol * pitchX;
  const x = Math.max(0, area.width - left - ICON_W);
  return { x, y: MOBILE_MARGIN + Math.max(0, row) * ROW_H };
}

function mobileCellOf(
  { x, y }: { x: number; y: number },
  area: { width: number },
): { col: number; row: number } {
  const { cols, pitchX, startLeft } = mobileGridMetrics(area);
  const left = area.width - x - ICON_W;
  const col =
    cols > 1 ? Math.max(0, Math.min(cols - 1, Math.round((left - startLeft) / pitchX))) : 0;
  const row = Math.max(0, Math.round((y - MOBILE_MARGIN) / ROW_H));
  return { col, row };
}

// Top-offset where the trash band begins: one cell above the bottom
// edge, but never above the top margin (degenerate tiny viewports).
// Everything from here to the bottom belongs to the trash section.
export function trashBandTop(area: { height: number }, options?: LayoutModeOptions) {
  const margin = marginFor(options);
  return Math.max(margin, area.height - margin - ROW_H);
}

// The Trash icon itself — bottom-right of its band.
export function trashPosition(
  area: {
    top: number;
    left: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  },
  options?: LayoutModeOptions,
) {
  if (useMobileLayout(options)) {
    const { startLeft } = mobileGridMetrics(area);
    return { x: Math.max(0, startLeft), y: trashBandTop(area, options) };
  }
  return { x: MARGIN, y: trashBandTop(area, options) };
}

// Rows a single main-section column can hold before it must wrap. The
// column stops at the trash band; always at least one row so a very
// short viewport still places icons (clamping keeps them on-screen).
export function mainRows(area: { height: number }, options?: LayoutModeOptions) {
  const margin = marginFor(options);
  return Math.max(1, Math.floor((trashBandTop(area, options) - margin) / ROW_H));
}

// Clamp a free / dragged position into the main section: on-screen and
// above the trash band (so it can never overlap the Trash). Used both
// when rendering a saved position and when a drag is dropped.
export function clampToMain(
  { x, y }: { x: number; y: number },
  area: { width: number; height: number },
  options?: LayoutModeOptions,
) {
  const maxX = Math.max(0, area.width - ICON_W);
  const maxY = Math.max(0, trashBandTop(area, options) - ICON_H);
  return {
    x: Math.max(0, Math.min(x, maxX)),
    y: Math.max(0, Math.min(y, maxY)),
  };
}

// Grid cell a position rounds to (for occupancy + auto-flow).
export function cellOf({ x, y }: { x: number; y: number }) {
  return {
    col: Math.max(0, Math.round((x - MARGIN) / COL_W)),
    row: Math.max(0, Math.round((y - MARGIN) / ROW_H)),
  };
}
export function cellKey(pos: { x: number; y: number }) {
  const { col, row } = cellOf(pos);
  return String(col) + "," + String(row);
}
export function cellPosition(col: number, row: number) {
  return { x: MARGIN + col * COL_W, y: MARGIN + row * ROW_H };
}

// Snap a free / dragged point onto the icon cell grid (96×80 on desktop,
// 4-column phone grid on mobile).
export function snapToCell(
  pos: { x: number; y: number },
  area: { width: number; height: number },
  options?: LayoutModeOptions,
) {
  const clamped = clampToMain(pos, area, options);
  if (useMobileLayout(options)) {
    const { col, row } = mobileCellOf(clamped, area);
    return clampToMain(mobileCellPosition(col, row, area), area, options);
  }
  const { col, row } = cellOf(clamped);
  return clampToMain(cellPosition(col, row), area, options);
}

// Next free cell, scanning column-major on desktop and row-major left-to-right
// on mobile, skipping any cell key already in `occupied`. Falls back to the
// origin if every cell is taken (accepts overlap — only happens on an
// implausibly packed desktop).
export function nextFreeSlot(
  occupied: Set<unknown>,
  area: { width: number; height: number },
  options?: LayoutModeOptions,
) {
  const rows = mainRows(area, options);
  if (useMobileLayout(options)) {
    const { cols } = mobileGridMetrics(area);
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        if (!occupied.has(String(col) + "," + String(row))) {
          return mobileCellPosition(col, row, area);
        }
      }
    }
    return mobileCellPosition(0, 0, area);
  }
  const maxCols = Math.max(1, Math.floor((area.width - MARGIN) / COL_W));
  for (let col = 0; col < maxCols; col++) {
    for (let row = 0; row < rows; row++) {
      if (!occupied.has(String(col) + "," + String(row))) return cellPosition(col, row);
    }
  }
  return cellPosition(0, 0);
}

// Resolve final render positions for an ordered list of main-section
// icons. Each item is { savedPos: {x,y} | null }. The goal is to move
// manually-placed icons as little as possible while never letting two
// share a cell:
//
//   1. Icons whose saved position already fits the main section keep it
//      exactly. They claim their cells first, so nothing else can
//      displace a correctly-placed icon.
//   2. Icons whose saved spot fell out of bounds (into the trash band or
//      off-screen) are nudged back to the nearest in-bounds spot and kept
//      there when its cell is free — they don't jump to another column
//      for a few pixels of overlap.
//   3. Whatever's left — icons with no saved position, or one whose
//      (nudged) cell genuinely collided — flows into the remaining free
//      cells (column-major on desktop, left-to-right row-major on mobile).
//
// Saved positions are never mutated, so growing the viewport back restores
// each icon to exactly where the user left it.
//
// Returns an array of {x,y} parallel to `items`.
export function resolvePositions(
  items: { savedPos?: { x: number; y: number } | null }[],
  area: { top: number; left: number; right: number; bottom: number; width: number; height: number },
  options?: LayoutModeOptions,
) {
  const mobile = useMobileLayout(options);
  const occupied = new Set<string>();
  const positions = Array.from({ length: items.length }) as { x: number; y: number }[];
  const deferred: number[] = [];

  const keyFor = (pos: { x: number; y: number }) => {
    if (mobile) {
      const { col, row } = mobileCellOf(pos, area);
      return String(col) + "," + String(row);
    }
    return cellKey(pos);
  };

  // Claim `pos`'s cell for item `i` when free; defer the item otherwise.
  const place = (i: number, pos: { x: number; y: number }) => {
    const key = keyFor(pos);
    if (occupied.has(key)) {
      deferred.push(i);
      return;
    }
    occupied.add(key);
    positions[i] = pos;
  };

  // Tier 1 — icons already in a valid spot keep it, claiming cells before
  // anything else so a nudged/flowed icon can never bump them.
  const nudged: [number, { x: number; y: number }][] = [];
  items.forEach((item: { savedPos?: { x: number; y: number } | null }, i: number) => {
    if (!item.savedPos) {
      deferred.push(i);
      return;
    }
    const clamped = clampToMain(item.savedPos, area, options);
    if (clamped.x === item.savedPos.x && clamped.y === item.savedPos.y) place(i, clamped);
    else nudged.push([i, clamped]);
  });

  // Tier 2 — nudged icons keep their nudged spot unless its cell collides.
  for (const [i, clamped] of nudged) place(i, clamped);

  // Tier 3 — everything still unplaced flows into the next free cell.
  for (const i of deferred) {
    const pos = nextFreeSlot(occupied, area, options);
    occupied.add(keyFor(pos));
    positions[i] = pos;
  }
  return positions;
}
