// Crosshair's picture, drawn in its painter worker on the desktop layer:
// the faint row+column trail behind the pointer, the hovered cell and its
// neighbours, click pulses along the click's row and column, the four
// crosshair corners framing the hovered obstacle (collapsed onto the
// pointer when nothing is hovered), and the typewriter [W×H] / [col, row]
// label. The page posts the pointer, the rect under it and the working area
// (index.ts); the desktop posts its obstacles.

import { workerCanvas } from "../../sdk/gui/drawing-worker.ts";
import { Paint, type Painter } from "../../sdk/gui/drawing.ts";
import { Color } from "../../sdk/std/color.ts";
import { Font } from "../../sdk/std/font.ts";
import type { JsonValue } from "../../sdk/std/json-value.ts";
import { itemAt, isUnknownArray } from "../../sdk/std/array.ts";
import { propertyAt } from "../../sdk/std/record.ts";

const CELL = 10; // the desktop's blueprint grid
const CHAR_ANIM_MS = 200;
const SCALE_ANIM_MS = 180;
const SIDE_REVEAL_STAGGER = 30;
const TRAIL_LIFE = 150;
const TRAIL_ALPHA = 0.018;
const HOVER_ALPHA = 0.18;
const PULSE_LIFE = 1000;
const PULSE_SPEED = 0.3;
// Port what painted: the old scene drew the label in its "mono" family
// (the system monospace face) but measured it in its "ui" family (VT323), so the
// characters sit on VT323's narrower advance and overlap a little.
const FONT = new Font("code", 12);
const MEASURE = new Font("", 12);

type Rect = readonly [left: number, top: number, right: number, bottom: number];

/** What the page posts (index.ts); the desktop also posts its obstacles. */
export type CrosshairMessage =
  | {
      readonly kind: "move";
      readonly x: number;
      readonly y: number;
      readonly resizing: boolean;
      /** The obstacle under the pointer, rounded like the obstacle feed's. */
      readonly rect: Rect | null;
      /** The working area's right and bottom edges. */
      readonly area: readonly [number, number];
    }
  | { readonly kind: "leave" }
  | { readonly kind: "click"; readonly x: number; readonly y: number }
  | { readonly kind: "unhover" };

// Animated label character state (typewriter + scale-in/out).
type LabelChar = {
  target: string;
  targetCode: number;
  startCode: number;
  code: number;
  startTime: number;
  scale: number;
  targetScale: number;
  scaleStartTime: number;
  display: string;
  settled?: boolean;
  removing?: boolean;
};

const isRect = (v: unknown): v is Rect =>
  isUnknownArray(v) && v.length === 4 && v.every((n) => typeof n === "number");
const isRecord = (v: JsonValue): v is { readonly [key: string]: JsonValue } =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const num = (v: unknown) => (typeof v === "number" ? v : 0);
const sameRect = (a: Rect, b: Rect) =>
  a[0] === b[0] && a[1] === b[1] && a[2] === b[2] && a[3] === b[3];

function trailKey(col: number, row: number) {
  return col * 10000 + row;
}

// Cell washes in the accent: many cells share an alpha, so paints are kept
// by alpha (quantized far below what 8-bit colour can show).
const washes = new Map<number, Paint>();
function wash(alpha: number): Paint {
  const key = Math.round(alpha * 100000);
  let paint = washes.get(key);
  if (!paint) {
    paint = new Paint().color(Color.accent).alpha(key / 100000);
    washes.set(key, paint);
  }
  return paint;
}
const CROSSHAIR = new Paint().color(Color.accent).alpha(0.025);
const LABEL = new Paint().color(Color.foreground).alpha(0.5);

// This worker is one run of the wallpaper: its module scope is the instance.
let W = 0;
let H = 0;
let rects: readonly Rect[] = [];
let mouseX = -1;
let mouseY = -1;
let hoverCol = -1;
let hoverRow = -1;
let prevCol = -1;
let prevRow = -1;
let hovered: Rect | null = null;
let resizing = false;
let areaRight = 0;
let areaBottom = 0;

// Row+column trail map: every cell on the cursor's current row + column
// gets stamped with the current timestamp, then fades over TRAIL_LIFE ms.
// The accumulated effect is a faint crosshair following the mouse.
const trail = new Map<number, number>();

// Click pulses radiate horizontally + vertically out from the click origin
// along its row and column.
const pulses: { col: number; row: number; time: number }[] = [];

// Four crosshair points; collapse to the cursor when nothing is hovered.
type Crosshair = { x: number; y: number };
const crosshairs: [Crosshair, Crosshair, Crosshair, Crosshair] = [
  { x: 0, y: 0 },
  { x: 0, y: 0 },
  { x: 0, y: 0 },
  { x: 0, y: 0 },
];
const crosshairTargets: [Crosshair, Crosshair, Crosshair, Crosshair] = [
  { x: 0, y: 0 },
  { x: 0, y: 0 },
  { x: 0, y: 0 },
  { x: 0, y: 0 },
];
let crosshairsActive = false;

// Label state: position + per-char animation (typewriter for the inner text
// + scale-in/out at the ends so length changes don't jitter).
let labelX = 0;
let labelY = 0;
let labelTargetX = 0;
let labelTargetY = 0;
let labelTargetText = "";
let labelChars: LabelChar[] = [];
let labelAlign: "left" | "right" = "left";
let lastDrawTime = 0;

function onMove(x: number, y: number) {
  mouseX = x;
  mouseY = y;
  const col = Math.floor(x / CELL);
  const row = Math.floor(y / CELL);
  hoverCol = col;
  hoverRow = row;

  // Stamp the cursor's row and column. Interpolate skipped cells so fast
  // pointer movement leaves a continuous trail instead of isolated marks.
  const now = performance.now();
  const cols = Math.ceil(W / CELL) + 1;
  const rows = Math.ceil(H / CELL) + 1;
  const cells: Array<[number, number]> = [[col, row]];
  if (prevCol >= 0 && (Math.abs(col - prevCol) > 1 || Math.abs(row - prevRow) > 1)) {
    const dx = col - prevCol;
    const dy = row - prevRow;
    const steps = Math.max(Math.abs(dx), Math.abs(dy));
    for (let i = 1; i < steps; i++)
      cells.push([Math.round(prevCol + (dx * i) / steps), Math.round(prevRow + (dy * i) / steps)]);
  }
  for (const [trailCol, trailRow] of cells) {
    for (let i = 0; i < cols; i++) trail.set(trailKey(i, trailRow), now);
    for (let i = 0; i < rows; i++) trail.set(trailKey(trailCol, i), now);
  }
  prevCol = col;
  prevRow = row;
}

function onLeave() {
  mouseX = -1;
  mouseY = -1;
  hoverCol = -1;
  hoverRow = -1;
  prevCol = -1;
  prevRow = -1;
  hovered = null;
}

workerCanvas()
  .onMessage((data) => {
    if (!isRecord(data)) return;
    switch (data.kind) {
      case "obstacles": {
        if (Array.isArray(data.rects)) rects = data.rects.filter(isRect);
        // A hovered obstacle that moved or went is let go until the pointer
        // moves again (the old per-frame re-query by geometry).
        const obstacle = hovered;
        if (obstacle && !rects.some((r) => sameRect(r, obstacle))) hovered = null;
        break;
      }
      case "move": {
        resizing = data.resizing === true;
        const rect = propertyAt(data, "rect");
        hovered = rect !== undefined && isRect(rect) ? rect : null;
        if (isUnknownArray(data.area)) {
          areaRight = num(data.area[0]);
          areaBottom = num(data.area[1]);
        }
        onMove(num(data.x), num(data.y));
        break;
      }
      case "leave":
        onLeave();
        break;
      case "click":
        pulses.push({
          col: Math.floor(num(data.x) / CELL),
          row: Math.floor(num(data.y) / CELL),
          time: performance.now(),
        });
        break;
      case "unhover":
        hovered = null;
        break;
    }
  })
  .onPaint(({ painter: p }) => {
    W = p.width;
    H = p.height;
    p.clear();
    draw(p, performance.now());
  });

function draw(p: Painter, now: number) {
  const dt = lastDrawTime ? (now - lastDrawTime) / 1000 : 0.016;
  lastDrawTime = now;
  const lerpF = 1 - Math.exp(-14 * dt);
  const cols = Math.ceil(W / CELL) + 1;
  const rows = Math.ceil(H / CELL) + 1;

  // Row+column trail cells (the faint cursor wake). Expired entries drop
  // out as we iterate.
  for (const [k, time] of trail) {
    const age = now - time;
    if (age > TRAIL_LIFE) {
      trail.delete(k);
      continue;
    }
    const progress = age / TRAIL_LIFE;
    const ease = 1 - progress * progress;
    const col = Math.floor(k / 10000);
    const row = k % 10000;
    p.drawRect(col * CELL, row * CELL, CELL, CELL, wash(TRAIL_ALPHA * ease));
  }

  // Hover cell + 3x3 neighbour glow. Manhattan-distance falloff so the four
  // orthogonal neighbours read brighter than the diagonals.
  if (hoverCol >= 0 && hoverRow >= 0) {
    p.drawRect(hoverCol * CELL, hoverRow * CELL, CELL, CELL, wash(HOVER_ALPHA));
    for (let dc = -1; dc <= 1; dc++) {
      for (let dr = -1; dr <= 1; dr++) {
        if (dc === 0 && dr === 0) continue;
        const nc = hoverCol + dc;
        const nr = hoverRow + dr;
        if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
        const dist = Math.abs(dc) + Math.abs(dr);
        p.drawRect(
          nc * CELL,
          nr * CELL,
          CELL,
          CELL,
          wash(HOVER_ALPHA * (dist === 1 ? 0.35 : 0.15)),
        );
      }
    }
  }

  // Click pulses along the click's row + column. Each pulse expands at
  // PULSE_SPEED cells/ms and fades over PULSE_LIFE.
  for (let i = pulses.length - 1; i >= 0; i--) {
    const pulse = pulses[i];
    if (pulse === undefined) continue;
    const age = now - pulse.time;
    if (age > PULSE_LIFE) {
      pulses.splice(i, 1);
      continue;
    }
    const reach = age * PULSE_SPEED;
    const fade = 1 - age / PULSE_LIFE;
    const fadeSq = fade * fade;
    for (let x = 0; x < cols; x++) {
      const dist = Math.abs(x - pulse.col);
      if (dist > reach) continue;
      const falloff = 1 - dist / Math.max(reach, 1);
      p.drawRect(x * CELL, pulse.row * CELL, CELL, CELL, wash(0.06 * falloff * fadeSq));
    }
    for (let y = 0; y < rows + 1; y++) {
      const dist = Math.abs(y - pulse.row);
      if (dist > reach) continue;
      const falloff = 1 - dist / Math.max(reach, 1);
      p.drawRect(pulse.col * CELL, y * CELL, CELL, CELL, wash(0.06 * falloff * fadeSq));
    }
  }

  if (hoverCol < 0 || hoverRow < 0) return;

  const cursorX = hoverCol * CELL + CELL / 2;
  const cursorY = hoverRow * CELL + CELL / 2;
  const snapCell = (v: number) => Math.floor(v / CELL) * CELL + CELL / 2;

  if (hovered) {
    // Frame the obstacle rect's four corners.
    const [left, top, right, bottom] = hovered;
    crosshairTargets[0] = { x: snapCell(left), y: snapCell(top) };
    crosshairTargets[1] = { x: snapCell(right), y: snapCell(top) };
    crosshairTargets[2] = { x: snapCell(left), y: snapCell(bottom) };
    crosshairTargets[3] = { x: snapCell(right), y: snapCell(bottom) };
    if (!crosshairsActive) {
      for (let i = 0; i < 4; i++) crosshairs[i] = { x: cursorX, y: cursorY };
      crosshairsActive = true;
    }
  } else {
    for (let i = 0; i < 4; i++) crosshairTargets[i] = { x: cursorX, y: cursorY };
    if (crosshairsActive) {
      const close = crosshairs.every(
        (ch) => Math.abs(ch.x - cursorX) < 1 && Math.abs(ch.y - cursorY) < 1,
      );
      if (close) crosshairsActive = false;
    }
  }

  // Lerp crosshairs toward targets (or snap during resize).
  for (let i = 0; i < 4; i++) {
    const ch = crosshairs[i];
    const target = crosshairTargets[i];
    if (ch === undefined || target === undefined) continue;
    if (resizing) {
      ch.x = target.x;
      ch.y = target.y;
    } else {
      ch.x += (target.x - ch.x) * lerpF;
      ch.y += (target.y - ch.y) * lerpF;
    }
  }

  // The crosshair lines: one cell wide, centred on their cell.
  const vertical = (x: number) => {
    p.drawRect(x - CELL / 2, 0, CELL, H, CROSSHAIR);
  };
  const horizontal = (y: number) => {
    p.drawRect(0, y - CELL / 2, W, CELL, CROSSHAIR);
  };
  if (crosshairsActive || hovered) {
    for (const x of new Set(crosshairs.map((ch) => Math.round(ch.x)))) vertical(x);
    for (const y of new Set(crosshairs.map((ch) => Math.round(ch.y)))) horizontal(y);
  } else {
    vertical(cursorX);
    horizontal(cursorY);
  }

  // Label - set targets and text.
  let newLabelText: string;
  if (hovered) {
    const [left, top, right, bottom] = hovered;
    newLabelText = `[${String(Math.round((right - left) / CELL))}×${String(Math.round((bottom - top) / CELL))}]`;
    // Position the label by the rect's geometry and the working area's
    // bounds: below the rect unless that leaves the area, right-aligned to
    // its right edge unless that does.
    const wantBelow = bottom + 16;
    const wantAbove = top - 4;
    labelTargetY = wantBelow + 4 > areaBottom ? wantAbove : wantBelow;
    if (right + 8 > areaRight) {
      labelTargetX = left;
      labelAlign = "left";
    } else {
      labelTargetX = right;
      labelAlign = "right";
    }
  } else {
    newLabelText = `[${String(hoverCol)}, ${String(hoverRow)}]`;
    const tw = p.measureText(newLabelText, MEASURE);
    labelAlign = "left";
    labelTargetX = mouseX > W / 2 ? mouseX - 8 - tw : mouseX + 8;
    labelTargetY = mouseY > H / 2 ? mouseY - 8 : mouseY + 20;
  }

  if (newLabelText !== labelTargetText) relabel(newLabelText, now);
  animateLabel(now);

  // Animate label position (snap during resize, and on bare desktop where
  // the cursor itself is the target — lerping there just makes the label
  // trail behind a fast-moving cursor).
  if (resizing || !hovered) {
    labelX = labelTargetX;
    labelY = labelTargetY;
  } else {
    labelX += (labelTargetX - labelX) * lerpF;
    labelY += (labelTargetY - labelY) * lerpF;
  }

  // Each character is centred in an M-wide cell scaled by its own scale,
  // its bottom on the label's y (the old scene's bottom baseline).
  const fullWidth = p.measureText("M", MEASURE);
  const descent = FONT.size - p.textAscent(FONT);
  let totalWidth = 0;
  for (const ch of labelChars) totalWidth += fullWidth * ch.scale;
  let xCursor = labelAlign === "right" ? Math.round(labelX) - totalWidth : Math.round(labelX);
  const baseY = Math.round(labelY);
  for (const ch of labelChars) {
    const s = ch.scale;
    if (s > 0.01) {
      p.save();
      p.translate(xCursor + (fullWidth * s) / 2, baseY);
      p.scale(s, s);
      p.drawText(ch.display, -p.measureText(ch.display, FONT) / 2, -descent, LABEL, FONT);
      p.restore();
    }
    xCursor += fullWidth * s;
  }
}

// A new label text: keep the characters that stay (they type over to their
// new letter), scale new ones in from the middle outwards and old ones out.
function relabel(text: string, now: number) {
  labelTargetText = text;
  const fresh = (target: string, scaleStartTime: number): LabelChar => ({
    target,
    targetCode: target.charCodeAt(0),
    startCode: 32,
    code: 32,
    startTime: now,
    scale: 0,
    targetScale: 1,
    scaleStartTime,
    display: " ",
  });
  const retarget = (ch: LabelChar, target: string) => {
    if (ch.target !== target) {
      ch.startCode = ch.code;
      ch.targetCode = target.charCodeAt(0);
      ch.target = target;
      ch.startTime = now;
      ch.settled = false;
    }
    ch.targetScale = 1;
  };

  const oldInner = labelChars.filter((c) => !c.removing).slice(1, -1);
  const newInner = text.slice(1, -1);
  const requiredAt = <T>(values: readonly T[], index: number, label: string): T => {
    const value = values[index];
    if (value === undefined)
      throw new RangeError(`${label} index ${String(index)} is out of range`);
    return value;
  };
  const requiredChar = (value: string | undefined, label: string): string => {
    if (value === undefined) throw new RangeError(`Missing ${label}`);
    return value;
  };
  const diff = newInner.length - oldInner.length;
  const builtInner: LabelChar[] = [];

  if (diff >= 0) {
    const leftAdds = Math.ceil(diff / 2);
    const rightAdds = Math.floor(diff / 2);
    for (let i = 0; i < leftAdds; i++)
      builtInner.push(
        fresh(
          requiredChar(newInner[i], "left reveal character"),
          now + (leftAdds - 1 - i) * SIDE_REVEAL_STAGGER,
        ),
      );
    for (let i = 0; i < oldInner.length; i++) {
      const old = requiredAt(oldInner, i, "existing label character");
      retarget(old, requiredChar(newInner[leftAdds + i], "retained label character"));
      builtInner.push(old);
    }
    for (let i = 0; i < rightAdds; i++)
      builtInner.push(
        fresh(
          requiredChar(newInner[leftAdds + oldInner.length + i], "right reveal character"),
          now + i * SIDE_REVEAL_STAGGER,
        ),
      );
  } else {
    const removeTotal = -diff;
    const leftRemoves = Math.ceil(removeTotal / 2);
    const rightRemoves = Math.floor(removeTotal / 2);
    const remove = (ch: LabelChar, stagger: number) => {
      ch.targetScale = 0;
      ch.scaleStartTime = now + stagger;
      ch.removing = true;
    };
    for (let i = 0; i < leftRemoves; i++)
      remove(requiredAt(oldInner, i, "left removal character"), i * SIDE_REVEAL_STAGGER);
    for (let i = 0; i < newInner.length; i++)
      retarget(
        requiredAt(oldInner, leftRemoves + i, "retained old label character"),
        requiredChar(newInner[i], "retained new label character"),
      );
    for (let i = 0; i < rightRemoves; i++)
      remove(
        requiredAt(oldInner, leftRemoves + newInner.length + i, "right removal character"),
        (rightRemoves - 1 - i) * SIDE_REVEAL_STAGGER,
      );
    builtInner.push(...oldInner);
  }

  const bracket = (c: string): LabelChar => ({
    target: c,
    targetCode: c.charCodeAt(0),
    startCode: c.charCodeAt(0),
    code: c.charCodeAt(0),
    startTime: now,
    scale: 1,
    targetScale: 1,
    scaleStartTime: now,
    display: c,
    settled: true,
  });
  const first = itemAt(labelChars, 0);
  const last = itemAt(labelChars, labelChars.length - 1);
  const leftBracket = first ?? bracket("[");
  const rightBracket = last && !last.removing ? last : bracket("]");
  leftBracket.target = requiredChar(text[0], "left label bracket");
  leftBracket.targetCode = text.charCodeAt(0);
  leftBracket.targetScale = 1;
  rightBracket.target = requiredChar(text[text.length - 1], "right label bracket");
  rightBracket.targetCode = text.charCodeAt(text.length - 1);
  rightBracket.targetScale = 1;
  labelChars = [leftBracket, ...builtInner, rightBracket];
}

// Step each character's scale and typewriter code.
function animateLabel(now: number) {
  for (let i = labelChars.length - 1; i >= 0; i--) {
    const ch = labelChars[i];
    if (ch === undefined) continue;
    if (ch.scale !== ch.targetScale && now >= ch.scaleStartTime) {
      const t = Math.min(1, (now - ch.scaleStartTime) / SCALE_ANIM_MS);
      const startScale = ch.targetScale === 0 ? 1 : 0;
      ch.scale = t >= 1 ? ch.targetScale : startScale + (ch.targetScale - startScale) * t;
    }
    if (ch.removing && ch.scale <= 0) {
      labelChars.splice(i, 1);
      continue;
    }
    if (!ch.settled && now >= ch.startTime) {
      const t = Math.min(1, (now - ch.startTime) / CHAR_ANIM_MS);
      ch.code = Math.round(ch.startCode + (ch.targetCode - ch.startCode) * t);
      ch.display = String.fromCharCode(ch.code);
      if (t >= 1) ch.settled = true;
    }
  }
}
