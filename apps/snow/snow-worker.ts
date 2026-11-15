// Snow's picture, drawn in its painter worker on the desktop layer. The
// physics runs on the page (index.ts), which posts the occupied 10 px grid
// cells every frame as `{ kind: "cells", cells: [col, row, col, row, …] }`;
// each display frame Paint draws the latest cells as 8×8 accent squares.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Paint } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";

const CELL = 10; // the desktop grid
const FLAKE_PAINT = new Paint().color(Color.accent).alpha(0.95);

// This worker is one run of the wallpaper: its module scope is the instance.
let cells: readonly number[] = [];

workerCanvas()
  .onMessage((data) => {
    if (typeof data !== "object" || data === null || Array.isArray(data)) return;
    const message = data as { readonly kind?: unknown; readonly cells?: unknown };
    if (message.kind !== "cells" || !Array.isArray(message.cells)) return;
    cells = (message.cells as readonly unknown[]).filter((n): n is number => typeof n === "number");
  })
  .onPaint(({ painter: p }) => {
    p.clear();
    for (let i = 0; i + 1 < cells.length; i += 2) {
      const col = cells[i];
      const row = cells[i + 1];
      if (col === undefined || row === undefined) continue;
      p.drawRect(col * CELL + 1, row * CELL + 1, CELL - 2, CELL - 2, FLAKE_PAINT);
    }
  });
