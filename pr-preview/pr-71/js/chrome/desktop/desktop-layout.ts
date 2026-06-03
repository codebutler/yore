// Pure desktop-icon section geometry — a faithful port of v1
// js/desktop/section-layout.js. No DOM / storage imports.
//
// Coordinate model matches the desktop renderer: every position is { x, y }
// where x = offset from the working area's RIGHT edge and y = offset from its
// TOP edge (icons anchor top-right). A larger x moves an icon LEFT; a larger y
// moves it DOWN.
//
// Two fixed sections; icons never move between them:
//   main  — anchored top-right, owns everything except the trash band. Icons
//            can be freely positioned (dragged) within it; any icon without a
//            saved position auto-flows down a column, wrapping into a new column
//            to the LEFT when the column would reach the trash band.
//   trash — a reserved band one cell tall along the bottom edge.
//
// clampToMain keeps free/dragged positions out of the trash band (and on-screen);
// nextFreeSlot does the column-major wrap; resolvePositions honors saved
// positions and flows the rest.

/** Gap from the working-area top/right edges. */
export const MARGIN = 40;
/** Horizontal pitch between columns. */
export const COL_W = 96;
/** Vertical pitch between icons in a column. */
export const ROW_H = 80;
/** Icon box width (matches the desktop tile recipe). */
export const ICON_W = 88;
/** Icon box height (approx; used for clamping). */
export const ICON_H = 80;

/** A working-area size: viewport minus the taskbar strut. */
export interface Area {
  width: number;
  height: number;
}

/** A top-right-anchored desktop position. */
export interface Pos {
  x: number;
  y: number;
}

/** An item the layout resolver places: a saved position, or null to auto-flow. */
export interface PlaceableItem {
  savedPos: Pos | null;
}

/**
 * Top-offset where the trash band begins: one cell above the bottom edge, never
 * above the top margin (degenerate tiny viewports). Everything from here to the
 * bottom belongs to the trash section.
 */
export function trashBandTop(area: Area): number {
  return Math.max(MARGIN, area.height - MARGIN - ROW_H);
}

/** The Trash icon itself — bottom-right of its band. */
export function trashPosition(area: Area): Pos {
  return { x: MARGIN, y: trashBandTop(area) };
}

/**
 * Rows a single main-section column holds before it must wrap. The column stops
 * at the trash band; always at least one row so a very short viewport still
 * places icons (clamping keeps them on-screen).
 */
export function mainRows(area: Area): number {
  return Math.max(1, Math.floor((trashBandTop(area) - MARGIN) / ROW_H));
}

/**
 * Clamp a free / dragged position into the main section: on-screen and above the
 * trash band (so it can never overlap the Trash).
 */
export function clampToMain(pos: Pos, area: Area): Pos {
  const maxX = Math.max(0, area.width - ICON_W);
  const maxY = Math.max(0, trashBandTop(area) - ICON_H);
  return {
    x: Math.max(0, Math.min(pos.x, maxX)),
    y: Math.max(0, Math.min(pos.y, maxY)),
  };
}

/** Grid cell a position rounds to (for occupancy + auto-flow). */
function cellOf(pos: Pos): { col: number; row: number } {
  return {
    col: Math.max(0, Math.round((pos.x - MARGIN) / COL_W)),
    row: Math.max(0, Math.round((pos.y - MARGIN) / ROW_H)),
  };
}

function cellKey(pos: Pos): string {
  const { col, row } = cellOf(pos);
  return `${col},${row}`;
}

function cellPosition(col: number, row: number): Pos {
  return { x: MARGIN + col * COL_W, y: MARGIN + row * ROW_H };
}

/**
 * Next free cell, scanning column-major within the main section and skipping any
 * cell key already in `occupied`. Wraps into a new column when the current one
 * fills (or reaches the trash band). Falls back to the origin if every cell is
 * taken (accepts overlap — only on an implausibly packed desktop).
 */
function nextFreeSlot(occupied: Set<string>, area: Area): Pos {
  const rows = mainRows(area);
  const maxCols = Math.max(1, Math.floor((area.width - MARGIN) / COL_W));
  for (let col = 0; col < maxCols; col++) {
    for (let row = 0; row < rows; row++) {
      if (!occupied.has(`${col},${row}`)) return cellPosition(col, row);
    }
  }
  return cellPosition(0, 0);
}

/**
 * Resolve final render positions for an ordered list of main-section icons,
 * moving manually-placed icons as little as possible while never letting two
 * share a cell:
 *
 *   1. Icons whose saved position already fits keep it exactly (claim cells
 *      first, so nothing displaces a correctly-placed icon).
 *   2. Icons whose saved spot fell out of bounds are nudged back in and kept
 *      there when the cell is free.
 *   3. Everything left (no saved position, or a genuine collision) flows
 *      column-major into the remaining free cells.
 *
 * Saved positions are never mutated, so growing the viewport back restores each
 * icon to exactly where the user left it. Returns positions parallel to `items`.
 */
export function resolvePositions(items: PlaceableItem[], area: Area): Pos[] {
  const occupied = new Set<string>();
  const positions: Pos[] = Array.from({ length: items.length });
  const deferred: number[] = [];

  const place = (i: number, pos: Pos): void => {
    const key = cellKey(pos);
    if (occupied.has(key)) {
      deferred.push(i);
      return;
    }
    occupied.add(key);
    positions[i] = pos;
  };

  // Tier 1 — icons already in a valid spot keep it, claiming cells first.
  const nudged: [number, Pos][] = [];
  items.forEach((item, i) => {
    if (!item.savedPos) {
      deferred.push(i);
      return;
    }
    const clamped = clampToMain(item.savedPos, area);
    if (clamped.x === item.savedPos.x && clamped.y === item.savedPos.y) place(i, clamped);
    else nudged.push([i, clamped]);
  });

  // Tier 2 — nudged icons keep their nudged spot unless its cell collides.
  for (const [i, clamped] of nudged) place(i, clamped);

  // Tier 3 — everything still unplaced flows into the next free cell.
  for (const i of deferred) {
    const pos = nextFreeSlot(occupied, area);
    occupied.add(cellKey(pos));
    positions[i] = pos;
  }
  return positions;
}
