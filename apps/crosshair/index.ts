// Crosshair wallpaper — the "blueprint reticle" that snaps four crosshair
// corners to the hovered window / dock-icon / h1, and animates a per-char
// [W×H] (or [col, row]) label next to it. Used to live inside the desktop
// grid canvas; now an opt-in wallpaper so it can be turned off.
//
// Reads cursor position via platform global pointer events (no DOM types).
// Determines hovered element by matching pointer coordinates to obstacle
// rects via getObstacleRects() (no e.target.closest()). Subscribes to
// TOPIC_BEFORE_MINIMIZE so a minimizing window stops being the framed
// target before its FLIP morph kicks off.

import { CELL, getResizingWindow } from "../../../sdk/system/windows/internal/state.ts";
import {
  registerLayer,
  type GridDrawState,
} from "../../../sdk/system/wallpaper/internal/canvas-grid.ts";
import { getObstacleRects } from "../../../sdk/system/wallpaper/internal/desktop-obstacles.ts";
import { workingArea } from "../../../sdk/system/windows/internal/index.ts";
import { on as busOn } from "../../../sdk/system/bus.ts";
import { TOPIC_BEFORE_MINIMIZE } from "../../../sdk/system/windows.ts";
import {
  onGlobalKeys,
  onGlobalPointerStream,
  type PointerSample,
} from "../../../sdk/platform/input.ts";
import { viewport } from "../../../sdk/platform/viewport.ts";
import { rgbColor } from "../../../sdk/gui/toolkit.ts";

const CHAR_ANIM_MS = 200;
const SCALE_ANIM_MS = 180;
const SIDE_REVEAL_STAGGER = 30;
const TRAIL_LIFE = 150;
const TRAIL_ALPHA = 0.018;
const HOVER_ALPHA = 0.18;
const PULSE_LIFE = 1000;
const PULSE_SPEED = 0.3;

function rgba(c: number[], a: number) {
  return rgbColor(c[0], c[1], c[2], a);
}

function obstacleKey(rect: { left: number; top: number; right: number; bottom: number }) {
  return `${Math.round(rect.left)},${Math.round(rect.top)},${Math.round(rect.right)},${Math.round(rect.bottom)}`;
}

function trailKey(col: number, row: number) {
  return col * 10000 + row;
}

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

// The per-frame payload canvas-grid.js passes to every registered layer.
export function create() {
  let active = false;
  let unregister: (() => void) | null = null;
  let unregisterKey: (() => void) | null = null;
  let unsubMinimize: (() => void) | null = null;
  let unsubPointer: (() => void) | null = null;

  // Cursor + hover state. Tracked here (not in canvas-grid) because only
  // the crosshair cares about which UI element is under the pointer.
  // hoveredRectKey identifies which obstacle rect (if any) is currently hovered,
  // allowing re-query each frame to get current position/size without storing refs.
  let mouseX = -1,
    mouseY = -1;
  let hoverCol = -1,
    hoverRow = -1;
  let prevCol = -1,
    prevRow = -1;
  let hoveredRectKey: string | null = null;

  // Row+column trail map: every cell on the cursor's current row + column
  // gets stamped with the current timestamp, then fades over TRAIL_LIFE
  // ms. The accumulated effect is a faint crosshair following the mouse.
  let trail = new Map<number, number>();

  // Click pulses radiate horizontally + vertically out from the click
  // origin along its row and column.
  let pulses: { col: number; row: number; time: number }[] = [];

  // Four crosshair points; collapse to the cursor when nothing is hovered.
  let crosshairs = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ];
  let crosshairTargets = [
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
    { x: 0, y: 0 },
  ];
  let crosshairsActive = false;

  // Label state: position + per-char animation (typewriter for the inner
  // text + scale-in/out at the ends so length changes don't jitter).
  let labelX = 0,
    labelY = 0;
  let labelTargetX = 0,
    labelTargetY = 0;
  let labelTargetText2 = "";
  let labelChars: LabelChar[] = [];
  let labelAlign = "left";
  let lastDrawTime = 0;
  let gridOffsetY = 0;

  function onPointerMove(sample: PointerSample) {
    mouseX = sample.clientX;
    mouseY = sample.clientY;

    // Match current obstacle geometry rather than retaining an element
    // reference. Windows can move between pointer events and are re-queried
    // during draw, so the geometry key keeps the target stable without DOM
    // event objects crossing the app boundary.
    const resizing = !!getResizingWindow();
    const rect = resizing
      ? null
      : getObstacleRects().find(
          (candidate) =>
            sample.clientX >= candidate.left &&
            sample.clientX < candidate.right &&
            sample.clientY >= candidate.top &&
            sample.clientY < candidate.bottom,
        );
    hoveredRectKey = rect ? obstacleKey(rect) : null;

    const col = Math.floor(sample.clientX / CELL);
    // The canvas grid may be document-scrolled by a fractional cell. The
    // frame supplies that visual offset; retaining the latest value keeps
    // pointer cells aligned with the rendered grid without reading the DOM.
    const row = Math.floor((sample.clientY - gridOffsetY) / CELL);
    hoverCol = col;
    hoverRow = row;

    // Stamp the cursor's row and column. Interpolate skipped cells so fast
    // pointer movement leaves a continuous trail instead of isolated marks.
    const now = performance.now();
    const { width, height } = viewport();
    const cols = Math.ceil(width / CELL) + 1;
    const rows = Math.ceil(height / CELL) + 1;
    const cells: Array<[number, number]> = [[col, row]];
    if (prevCol >= 0 && (Math.abs(col - prevCol) > 1 || Math.abs(row - prevRow) > 1)) {
      const dx = col - prevCol;
      const dy = row - prevRow;
      const steps = Math.max(Math.abs(dx), Math.abs(dy));
      for (let i = 1; i < steps; i++) {
        cells.push([
          Math.round(prevCol + (dx * i) / steps),
          Math.round(prevRow + (dy * i) / steps),
        ]);
      }
    }
    for (const [trailCol, trailRow] of cells) {
      for (let i = 0; i < cols; i++) trail.set(trailKey(i, trailRow), now);
      for (let i = 0; i < rows; i++) trail.set(trailKey(trailCol, i), now);
    }
    prevCol = col;
    prevRow = row;
  }

  function onPointerLeave() {
    mouseX = -1;
    mouseY = -1;
    hoverCol = -1;
    hoverRow = -1;
    prevCol = -1;
    prevRow = -1;
    hoveredRectKey = null;
  }

  function onPointerClick(sample: PointerSample) {
    pulses.push({
      col: Math.floor(sample.clientX / CELL),
      row: Math.floor((sample.clientY - gridOffsetY) / CELL),
      time: performance.now(),
    });
  }

  function start() {
    if (active) return;
    active = true;
    crosshairs = [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ];
    crosshairTargets = [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ];
    crosshairsActive = false;
    labelChars = [];
    labelTargetText2 = "";
    lastDrawTime = 0;
    trail = new Map();
    pulses = [];
    prevCol = -1;
    prevRow = -1;
    gridOffsetY = 0;
    hoveredRectKey = null;

    unsubPointer = onGlobalPointerStream({
      onMove: onPointerMove,
      onLeave: onPointerLeave,
      onClick: onPointerClick,
    });

    unregisterKey = onGlobalKeys((sample) => {
      if (sample.kind !== "down" || sample.key !== "Escape") return;
      sample.consume();
      stop();
    });

    // A minimizing window's FLIP morph fires before pointer events get a
    // chance to see the new animating state, so explicitly drop the reference.
    unsubMinimize = busOn(TOPIC_BEFORE_MINIMIZE, () => {
      hoveredRectKey = null;
    });
    unregister = registerLayer(draw);
  }

  function stop() {
    if (!active) return;
    active = false;
    if (unregister) {
      unregister();
      unregister = null;
    }
    if (unregisterKey) {
      unregisterKey();
      unregisterKey = null;
    }
    if (unsubMinimize) {
      unsubMinimize();
      unsubMinimize = null;
    }
    if (unsubPointer) {
      unsubPointer();
      unsubPointer = null;
    }
    hoveredRectKey = null;
    pulses = [];
    crosshairs = [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ];
    crosshairTargets = [
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ];
    labelChars = [];
    trail = new Map<number, number>();
    prevCol = -1;
    prevRow = -1;
    gridOffsetY = 0;
  }

  function isActive() {
    return active;
  }

  function draw({ add, measureText, theme, now, W, H, cols, rows, oY }: GridDrawState) {
    const dt = lastDrawTime ? (now - lastDrawTime) / 1000 : 0.016;
    lastDrawTime = now;
    gridOffsetY = oY;
    const lerpF = 1 - Math.exp(-14 * dt);

    // Row+column trail cells (the faint cursor wake). Expired entries
    // drop out as we iterate.
    for (const [k, time] of trail) {
      const age = now - time;
      if (age > TRAIL_LIFE) {
        trail.delete(k);
        continue;
      }
      const progress = age / TRAIL_LIFE;
      const ease = 1 - progress * progress;
      const alpha = TRAIL_ALPHA * ease;
      const col = Math.floor(k / 10000);
      const row = k % 10000;
      add({
        type: "rectangle",
        origin: [col * CELL, row * CELL + oY],
        size: [CELL, CELL],
        fill: rgba(theme.fill, alpha),
      });
    }

    // Hover cell + 3x3 neighbour glow. Manhattan-distance falloff so the
    // four orthogonal neighbours read brighter than the diagonals.
    if (hoverCol >= 0 && hoverRow >= 0) {
      add({
        type: "rectangle",
        origin: [hoverCol * CELL, hoverRow * CELL + oY],
        size: [CELL, CELL],
        fill: rgba(theme.fill, HOVER_ALPHA),
      });
      for (let dc = -1; dc <= 1; dc++) {
        for (let dr = -1; dr <= 1; dr++) {
          if (dc === 0 && dr === 0) continue;
          const nc = hoverCol + dc;
          const nr = hoverRow + dr;
          if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
          const dist = Math.abs(dc) + Math.abs(dr);
          add({
            type: "rectangle",
            origin: [nc * CELL, nr * CELL + oY],
            size: [CELL, CELL],
            fill: rgba(theme.fill, HOVER_ALPHA * (dist === 1 ? 0.35 : 0.15)),
          });
        }
      }
    }

    // Click pulses along the click's row + column. Each pulse expands at
    // PULSE_SPEED cells/ms and fades over PULSE_LIFE.
    for (let i = pulses.length - 1; i >= 0; i--) {
      const p = pulses[i];
      const age = now - p.time;
      if (age > PULSE_LIFE) {
        pulses.splice(i, 1);
        continue;
      }
      const reach = age * PULSE_SPEED;
      const fade = 1 - age / PULSE_LIFE;
      const fadeSq = fade * fade;
      for (let x = 0; x < cols; x++) {
        const dist = Math.abs(x - p.col);
        if (dist > reach) continue;
        const falloff = 1 - dist / Math.max(reach, 1);
        const a = 0.06 * falloff * fadeSq;
        add({
          type: "rectangle",
          origin: [x * CELL, p.row * CELL + oY],
          size: [CELL, CELL],
          fill: rgba(theme.fill, a),
        });
      }
      for (let y = 0; y < rows + 1; y++) {
        const dist = Math.abs(y - p.row);
        if (dist > reach) continue;
        const falloff = 1 - dist / Math.max(reach, 1);
        const a = 0.06 * falloff * fadeSq;
        add({
          type: "rectangle",
          origin: [p.col * CELL, y * CELL + oY],
          size: [CELL, CELL],
          fill: rgba(theme.fill, a),
        });
      }
    }

    if (hoverCol < 0 || hoverRow < 0) return;

    const cursorX = hoverCol * CELL + CELL / 2;
    const cursorY = hoverRow * CELL + CELL / 2 + oY;

    // Query the hovered rect (if any) by matching the key we tracked.
    let hoveredRect = null;
    if (hoveredRectKey) {
      const rects = getObstacleRects();
      for (const rect of rects) {
        const key = obstacleKey(rect);
        if (key === hoveredRectKey) {
          hoveredRect = rect;
          break;
        }
      }
    }

    if (hoveredRect) {
      // Frame the obstacle rect's four corners. The rect is viewport-relative.
      crosshairTargets[0] = {
        x: Math.floor(hoveredRect.left / CELL) * CELL + CELL / 2,
        y: Math.floor(hoveredRect.top / CELL) * CELL + CELL / 2 + oY,
      };
      crosshairTargets[1] = {
        x: Math.floor(hoveredRect.right / CELL) * CELL + CELL / 2,
        y: Math.floor(hoveredRect.top / CELL) * CELL + CELL / 2 + oY,
      };
      crosshairTargets[2] = {
        x: Math.floor(hoveredRect.left / CELL) * CELL + CELL / 2,
        y: Math.floor(hoveredRect.bottom / CELL) * CELL + CELL / 2 + oY,
      };
      crosshairTargets[3] = {
        x: Math.floor(hoveredRect.right / CELL) * CELL + CELL / 2,
        y: Math.floor(hoveredRect.bottom / CELL) * CELL + CELL / 2 + oY,
      };
      if (!crosshairsActive) {
        for (let i = 0; i < 4; i++) {
          crosshairs[i] = { x: cursorX, y: cursorY };
        }
        crosshairsActive = true;
      }
    } else {
      for (let i = 0; i < 4; i++) {
        crosshairTargets[i] = { x: cursorX, y: cursorY };
      }
      if (crosshairsActive) {
        const close = crosshairs.every(
          (ch) => Math.abs(ch.x - cursorX) < 1 && Math.abs(ch.y - cursorY) < 1,
        );
        if (close) crosshairsActive = false;
      }
    }

    // Lerp crosshairs toward targets (or snap during resize)
    const snap = !!getResizingWindow();
    for (let i = 0; i < 4; i++) {
      if (snap) {
        crosshairs[i].x = crosshairTargets[i].x;
        crosshairs[i].y = crosshairTargets[i].y;
      } else {
        crosshairs[i].x += (crosshairTargets[i].x - crosshairs[i].x) * lerpF;
        crosshairs[i].y += (crosshairTargets[i].y - crosshairs[i].y) * lerpF;
      }
    }

    // Draw crosshairs
    const crosshairColor = rgba(theme.crosshair, 0.025);
    if (crosshairsActive || hoveredRectKey) {
      const xVals = [...new Set(crosshairs.map((ch) => Math.round(ch.x)))];
      const yVals = [...new Set(crosshairs.map((ch) => Math.round(ch.y)))];
      for (const x of xVals) {
        add({ type: "line", from: [x, 0], to: [x, H], color: crosshairColor, width: CELL });
      }
      for (const y of yVals) {
        add({ type: "line", from: [0, y], to: [W, y], color: crosshairColor, width: CELL });
      }
    } else {
      add(
        { type: "line", from: [cursorX, 0], to: [cursorX, H], color: crosshairColor, width: CELL },
        { type: "line", from: [0, cursorY], to: [W, cursorY], color: crosshairColor, width: CELL },
      );
    }

    // Label - set targets and text
    let newLabelText;
    if (hoveredRectKey) {
      // Query obstacles again to find the rect matching hoveredRectKey
      const rects = getObstacleRects();
      const rect = rects.find((r) => obstacleKey(r) === hoveredRectKey);
      if (!rect) {
        // Fallback if rect no longer exists (e.g., element removed)
        hoveredRectKey = null;
      }
      if (rect) {
        const width = rect.right - rect.left;
        const height = rect.bottom - rect.top;
        const w = Math.round(width / CELL);
        const h = Math.round(height / CELL);
        newLabelText = `[${w}×${h}]`;
        // Position label based on rect dimensions and working area bounds.
        // No element type checks (tagName) — use rect geometry heuristics instead.
        // Dock icons and small elements naturally position well with the default logic
        // since small width triggers left-align, and small height allows above positioning.
        const wa = workingArea();
        const wantBelow = rect.bottom + 16;
        const wantAbove = rect.top - 4;
        labelTargetY = wantBelow + 4 > wa.bottom ? wantAbove : wantBelow;
        if (rect.right + 8 > wa.right) {
          labelTargetX = rect.left;
          labelAlign = "left";
        } else {
          labelTargetX = rect.right;
          labelAlign = "right";
        }
      }
    } else {
      const halfW = W / 2;
      const halfH = H / 2;
      newLabelText = `[${hoverCol}, ${hoverRow - Math.floor(oY / CELL)}]`;
      const tw = measureText(newLabelText, 12);
      labelAlign = "left";
      labelTargetX = mouseX > halfW ? mouseX - 8 - tw : mouseX + 8;
      labelTargetY = mouseY > halfH ? mouseY - 8 : mouseY + 20;
    }

    // Detect text change and rebuild labelChars
    if (newLabelText && newLabelText !== labelTargetText2) {
      labelTargetText2 = newLabelText;

      const oldInner = labelChars.filter((c) => !c.removing).slice(1, -1);
      const newInner = newLabelText.slice(1, -1);
      const oldInnerLen = oldInner.length;
      const newInnerLen = newInner.length;
      const diff = newInnerLen - oldInnerLen;

      const builtInner: LabelChar[] = [];

      if (diff >= 0) {
        const leftAdds = Math.ceil(diff / 2);
        const rightAdds = Math.floor(diff / 2);

        for (let i = 0; i < leftAdds; i++) {
          const stagger = (leftAdds - 1 - i) * SIDE_REVEAL_STAGGER;
          builtInner.push({
            target: newInner[i],
            targetCode: newInner.charCodeAt(i),
            startCode: 32,
            code: 32,
            startTime: now,
            scale: 0,
            targetScale: 1,
            scaleStartTime: now + stagger,
            display: " ",
          });
        }
        for (let i = 0; i < oldInner.length; i++) {
          const newCharIdx = leftAdds + i;
          const t = newInner[newCharIdx];
          const oldCh = oldInner[i];
          if (oldCh.target !== t) {
            oldCh.startCode = oldCh.code;
            oldCh.targetCode = t.charCodeAt(0);
            oldCh.target = t;
            oldCh.startTime = now;
            oldCh.settled = false;
          }
          oldCh.targetScale = 1;
          builtInner.push(oldCh);
        }
        for (let i = 0; i < rightAdds; i++) {
          const newCharIdx = leftAdds + oldInner.length + i;
          const stagger = i * SIDE_REVEAL_STAGGER;
          builtInner.push({
            target: newInner[newCharIdx],
            targetCode: newInner.charCodeAt(newCharIdx),
            startCode: 32,
            code: 32,
            startTime: now,
            scale: 0,
            targetScale: 1,
            scaleStartTime: now + stagger,
            display: " ",
          });
        }
      } else {
        const removeTotal = -diff;
        const leftRemoves = Math.ceil(removeTotal / 2);
        const rightRemoves = Math.floor(removeTotal / 2);

        for (let i = 0; i < leftRemoves; i++) {
          const stagger = i * SIDE_REVEAL_STAGGER;
          oldInner[i].targetScale = 0;
          oldInner[i].scaleStartTime = now + stagger;
          oldInner[i].removing = true;
        }
        for (let i = 0; i < newInnerLen; i++) {
          const oldCh = oldInner[leftRemoves + i];
          const t = newInner[i];
          if (oldCh.target !== t) {
            oldCh.startCode = oldCh.code;
            oldCh.targetCode = t.charCodeAt(0);
            oldCh.target = t;
            oldCh.startTime = now;
            oldCh.settled = false;
          }
          oldCh.targetScale = 1;
        }
        for (let i = 0; i < rightRemoves; i++) {
          const idx = leftRemoves + newInnerLen + i;
          const stagger = (rightRemoves - 1 - i) * SIDE_REVEAL_STAGGER;
          oldInner[idx].targetScale = 0;
          oldInner[idx].scaleStartTime = now + stagger;
          oldInner[idx].removing = true;
        }
        builtInner.push(...oldInner);
      }

      const leftBracket: LabelChar = labelChars[0] || {
        target: "[",
        targetCode: 91,
        startCode: 91,
        code: 91,
        startTime: now,
        scale: 1,
        targetScale: 1,
        scaleStartTime: now,
        display: "[",
        settled: true,
      };
      leftBracket.target = newLabelText[0];
      leftBracket.targetCode = newLabelText.charCodeAt(0);
      leftBracket.targetScale = 1;
      if (leftBracket.scale === undefined) leftBracket.scale = 1;

      const rightBracket: LabelChar =
        labelChars.length > 0 &&
        labelChars[labelChars.length - 1] &&
        !labelChars[labelChars.length - 1].removing
          ? labelChars[labelChars.length - 1]
          : {
              target: "]",
              targetCode: 93,
              startCode: 93,
              code: 93,
              startTime: now,
              scale: 1,
              targetScale: 1,
              scaleStartTime: now,
              display: "]",
              settled: true,
            };
      rightBracket.target = newLabelText[newLabelText.length - 1];
      rightBracket.targetCode = newLabelText.charCodeAt(newLabelText.length - 1);
      rightBracket.targetScale = 1;
      if (rightBracket.scale === undefined) rightBracket.scale = 1;

      labelChars = [leftBracket, ...builtInner, rightBracket];
    }

    // Animate each character
    for (let i = labelChars.length - 1; i >= 0; i--) {
      const ch = labelChars[i];

      if (ch.scale !== ch.targetScale) {
        if (now >= ch.scaleStartTime) {
          const elapsed = now - ch.scaleStartTime;
          const t = Math.min(1, elapsed / SCALE_ANIM_MS);
          const startScale = ch.targetScale === 0 ? 1 : 0;
          ch.scale = startScale + (ch.targetScale - startScale) * t;
          if (t >= 1) ch.scale = ch.targetScale;
        }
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

    // Animate label position (snap during resize, and on bare desktop where
    // the cursor itself is the target — lerping there just makes the label
    // trail behind a fast-moving cursor).
    if (getResizingWindow() || !hoveredRectKey) {
      labelX = labelTargetX;
      labelY = labelTargetY;
    } else {
      labelX += (labelTargetX - labelX) * lerpF;
      labelY += (labelTargetY - labelY) * lerpF;
    }

    const labelColor = rgba(theme.text, 0.5);
    const fullWidth = measureText("M", 12);
    let totalWidth = 0;
    for (const ch of labelChars) {
      totalWidth += fullWidth * (ch.scale ?? 1);
    }
    const startX = labelAlign === "right" ? Math.round(labelX) - totalWidth : Math.round(labelX);
    const baseY = Math.round(labelY);
    let xCursor = startX;
    for (const ch of labelChars) {
      const s = ch.scale ?? 1;
      if (s > 0.01) {
        add({
          type: "group",
          transform: { translate: [xCursor + (fullWidth * s) / 2, baseY], scale: [s, s] },
          children: [
            {
              type: "text",
              at: [0, 0],
              text: ch.display,
              color: labelColor,
              size: 12,
              family: "mono",
              align: "center",
              baseline: "bottom",
            },
          ],
        });
      }
      xCursor += fullWidth * s;
    }
  }

  return { start, stop, isActive };
}
