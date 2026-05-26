// Pure desktop-icon section geometry. No DOM / storage imports so it
// loads cleanly headless under `bun test`.
//
// Coordinate model matches the desktop renderer: every position is
// { x, y } where x = offset from the working area's RIGHT edge and
// y = offset from its TOP edge (icons anchor top-right). A larger x
// moves an icon LEFT; a larger y moves it DOWN.
//
// The desktop has two fixed sections; icons never move between them:
//   main  — anchored top-right. Owns the whole desktop EXCEPT the
//            trash band. Icons can be freely positioned (dragged) within
//            it, and any icon without a saved position auto-flows down a
//            column, wrapping into a new column to the LEFT when the
//            column would reach the trash band.
//   trash — a reserved band one cell tall along the bottom edge, holding
//            the Trash. Nothing else may be dropped or flowed into it.
//
// `clampToMain` keeps free/dragged positions out of the trash band (and
// on-screen); `nextFreeSlot` does the column-major wrap for auto-placed
// icons. Both read the band from `trashBandTop`, so shrinking the
// viewport pushes the boundary up and makes the main section wrap into
// more columns rather than colliding with the Trash.

export const MARGIN = 40;   // gap from the working-area top/right edges
export const COL_W  = 96;   // horizontal pitch between columns
export const ROW_H  = 80;   // vertical pitch between icons in a column
export const ICON_W = 88;   // icon box width  (matches cb-desktop-icon.css)
export const ICON_H = 80;   // icon box height (approx; used for clamping)

// Top-offset where the trash band begins: one cell above the bottom
// edge, but never above the top margin (degenerate tiny viewports).
// Everything from here to the bottom belongs to the trash section.
export function trashBandTop(area) {
  return Math.max(MARGIN, area.height - MARGIN - ROW_H);
}

// The Trash icon itself — bottom-right of its band.
export function trashPosition(area) {
  return { x: MARGIN, y: trashBandTop(area) };
}

// Rows a single main-section column can hold before it must wrap. The
// column stops at the trash band; always at least one row so a very
// short viewport still places icons (clamping keeps them on-screen).
export function mainRows(area) {
  return Math.max(1, Math.floor((trashBandTop(area) - MARGIN) / ROW_H));
}

// Clamp a free / dragged position into the main section: on-screen and
// above the trash band (so it can never overlap the Trash). Used both
// when rendering a saved position and when a drag is dropped.
export function clampToMain({ x, y }, area) {
  const maxX = Math.max(0, area.width - ICON_W);
  const maxY = Math.max(0, trashBandTop(area) - ICON_H);
  return {
    x: Math.max(0, Math.min(x, maxX)),
    y: Math.max(0, Math.min(y, maxY)),
  };
}

// Grid cell a position rounds to (for occupancy + auto-flow).
export function cellOf({ x, y }) {
  return {
    col: Math.max(0, Math.round((x - MARGIN) / COL_W)),
    row: Math.max(0, Math.round((y - MARGIN) / ROW_H)),
  };
}
export function cellKey(pos) {
  const { col, row } = cellOf(pos);
  return col + ',' + row;
}
export function cellPosition(col, row) {
  return { x: MARGIN + col * COL_W, y: MARGIN + row * ROW_H };
}

// Next free cell, scanning column-major within the main section and
// skipping any cell key already in `occupied`. Wraps into a new column
// when the current one fills (or reaches the trash band). Falls back to
// the origin if every cell is taken (accepts overlap, like the old
// behavior — only happens on an implausibly packed desktop).
export function nextFreeSlot(occupied, area) {
  const rows = mainRows(area);
  const maxCols = Math.max(1, Math.floor((area.width - MARGIN) / COL_W));
  for (let col = 0; col < maxCols; col++) {
    for (let row = 0; row < rows; row++) {
      if (!occupied.has(col + ',' + row)) return cellPosition(col, row);
    }
  }
  return cellPosition(0, 0);
}

// Resolve final render positions for an ordered list of main-section
// icons. Each item is { savedPos: {x,y} | null }. A saved position is
// honored only when it fits the main section *unchanged* (the clamp
// didn't move it) AND its cell isn't already taken; otherwise the icon
// flows into the next free cell (column-major, wrapping). This keeps free
// positioning while guaranteeing no two icons ever share a cell — so
// icons whose saved spot falls into a shrunken trash band (or onto
// another icon) re-flow into a new column instead of piling up. The
// saved position is never mutated, so growing the viewport back restores
// the icon to where the user left it.
//
// Returns an array of {x,y} parallel to `items`.
export function resolvePositions(items, area) {
  const occupied = new Set();
  const positions = new Array(items.length);
  const flow = [];
  items.forEach((item, i) => {
    const saved = item.savedPos;
    if (saved) {
      const clamped = clampToMain(saved, area);
      const key = cellKey(clamped);
      if (clamped.x === saved.x && clamped.y === saved.y && !occupied.has(key)) {
        positions[i] = clamped;
        occupied.add(key);
        return;
      }
    }
    flow.push(i);
  });
  for (const i of flow) {
    const pos = nextFreeSlot(occupied, area);
    occupied.add(cellKey(pos));
    positions[i] = pos;
  }
  return positions;
}
