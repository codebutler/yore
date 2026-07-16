// Crosshair wallpaper — the "blueprint reticle" that snaps four crosshair
// corners to the hovered window / dock-icon / h1, and animates a per-char
// [W×H] (or [col, row]) label next to it. Used to live inside the desktop
// grid canvas; now an opt-in wallpaper so it can be turned off.
//
// Reads cursor position via its own pointermove (it needs e.target.closest
// to find the hovered element anyway, so the mouse coords come along for
// free). Subscribes to TOPIC_BEFORE_MINIMIZE so a minimizing window stops
// being the framed target before its FLIP morph kicks off.

import { CELL, getResizingWindow } from "../../state.js";
import { registerLayer } from "../../canvas-grid.js";
import { workingArea } from "../../window-manager/index.js";
import { pushHandler } from "../../keyboard.js";
import { on as busOn } from "../../bus.js";
import { TOPIC_BEFORE_MINIMIZE } from "../../window-actions.js";
import { WINDOW_SEL } from "../../window-manager/window-el.js";

const CHAR_ANIM_MS = 200;
const SCALE_ANIM_MS = 180;
const SIDE_REVEAL_STAGGER = 30;
const TRAIL_LIFE = 150;
const TRAIL_ALPHA = 0.018;
const HOVER_ALPHA = 0.18;
const PULSE_LIFE = 1000;
const PULSE_SPEED = 0.3;

function rgba(c: number[], a: number) {
  return `rgba(${c[0]},${c[1]},${c[2]},${a})`;
}
function trailKey(c: number, r: number) {
  return c * 10000 + r;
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
type LayerFrame = {
  ctx: CanvasRenderingContext2D;
  theme: { crosshair: number[]; fill: number[]; text: number[] };
  now: number;
  dt: number;
  W: number;
  H: number;
  CELL: number;
  oY: number;
  cols: number;
  rows: number;
};

export function create() {
  let active = false;
  let unregister: (() => void) | null = null;
  let unregisterKey: (() => void) | null = null;
  let unsubMinimize: (() => void) | null = null;
  let pointerHandler: ((ev: PointerEvent) => void) | null = null;
  let leaveHandler: (() => void) | null = null;

  // Cursor + hover state. Tracked here (not in canvas-grid) because only
  // the crosshair cares about which element is under the pointer.
  let mouseX = -1,
    mouseY = -1;
  let hoverCol = -1,
    hoverRow = -1;
  let prevCol = -1,
    prevRow = -1;
  let hoveredEl: HTMLElement | null = null;

  // Row+column trail map: every cell on the cursor's current row + column
  // gets stamped with the current timestamp, then fades over TRAIL_LIFE
  // ms. The accumulated effect is a faint crosshair following the mouse.
  let trail = new Map();

  // Click pulses radiate horizontally + vertically out from the click
  // origin along its row and column.
  let pulses: { col: number; row: number; time: number }[] = [];
  let clickHandler: ((ev: MouseEvent) => void) | null = null;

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

  function onPointerMove(e: PointerEvent) {
    mouseX = e.clientX;
    mouseY = e.clientY;
    const resizing = getResizingWindow();
    // An in-progress desktop marquee acts as the hovered "window" so the
    // crosshair frames the selection rectangle. The marquee div is
    // pointer-events: none so e.target never lands on it — look it up
    // directly. Scoped to cb-desktop to avoid Filer's in-window marquee
    // fighting with its containing window's own crosshair frame.
    const desktopMarquee = document.querySelector<HTMLElement>("cb-desktop > .cb-marquee");
    if (desktopMarquee) {
      hoveredEl = desktopMarquee;
    } else if (resizing) {
      hoveredEl = resizing;
    } else {
      hoveredEl = (e.target as HTMLElement).closest<HTMLElement>(
        ".grid-highlight, cb-task-button, cb-desktop-icon, " +
          "cb-start-menu, .cb-start-submenu, cb-taskbar, " +
          ".cb-context-menu, .cb-volume-flyout, .cb-dialog",
      );
    }
    if (hoveredEl && hoveredEl.dataset.animating) hoveredEl = null;
    const scrollOY = window.scrollY % CELL;
    const c = Math.floor(e.clientX / CELL);
    const r = Math.floor((e.clientY + scrollOY) / CELL);
    hoverCol = c;
    hoverRow = r;

    // Stamp the trail along the cursor's row + column. Fill in skipped
    // cells when the pointer moves more than one cell since the last
    // event (fast cursor / drag) so the trail doesn't gap.
    const now = performance.now();
    const cols = Math.ceil(window.innerWidth / CELL) + 1;
    const rows = Math.ceil(window.innerHeight / CELL) + 1;
    const allCells = [[c, r]];
    if (prevCol >= 0 && (Math.abs(c - prevCol) > 1 || Math.abs(r - prevRow) > 1)) {
      const dx = c - prevCol;
      const dy = r - prevRow;
      const steps = Math.max(Math.abs(dx), Math.abs(dy));
      for (let i = 1; i < steps; i++) {
        allCells.push([
          Math.round(prevCol + (dx * i) / steps),
          Math.round(prevRow + (dy * i) / steps),
        ]);
      }
    }
    for (const [cc, rr] of allCells) {
      for (let i = 0; i < cols; i++) trail.set(trailKey(i, rr), now);
      for (let i = 0; i < rows; i++) trail.set(trailKey(cc, i), now);
    }
    prevCol = c;
    prevRow = r;
  }

  function onMouseLeave() {
    hoverCol = -1;
    hoverRow = -1;
    prevCol = -1;
    prevRow = -1;
    mouseX = -1;
    mouseY = -1;
  }

  function onClick(e: MouseEvent) {
    const scrollOY = window.scrollY % CELL;
    pulses.push({
      col: Math.floor(e.clientX / CELL),
      row: Math.floor((e.clientY + scrollOY) / CELL),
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
    pointerHandler = onPointerMove;
    leaveHandler = onMouseLeave;
    clickHandler = onClick;
    window.addEventListener("pointermove", pointerHandler);
    document.addEventListener("mouseleave", leaveHandler);
    window.addEventListener("click", clickHandler);
    unregisterKey = pushHandler("crosshair", (e: { key: string }) => {
      if (e.key === "Escape") {
        stop();
        return true;
      }
      return false;
    });
    // A minimizing window's FLIP morph fires before pointermove gets a
    // chance to see the new dataset.animating flag, so explicitly drop
    // the reference here. Same intent as the old canvas-grid clearHoverIf.
    unsubMinimize = busOn(TOPIC_BEFORE_MINIMIZE, (win: unknown) => {
      if (hoveredEl === win) hoveredEl = null;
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
    if (pointerHandler) {
      window.removeEventListener("pointermove", pointerHandler);
      pointerHandler = null;
    }
    if (leaveHandler) {
      document.removeEventListener("mouseleave", leaveHandler);
      leaveHandler = null;
    }
    if (clickHandler) {
      window.removeEventListener("click", clickHandler);
      clickHandler = null;
    }
    hoveredEl = null;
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
    trail = new Map();
    prevCol = -1;
    prevRow = -1;
  }

  function isActive() {
    return active;
  }

  function draw({ ctx, theme, now, W, H, cols, rows }: LayerFrame) {
    const dt = lastDrawTime ? (now - lastDrawTime) / 1000 : 0.016;
    lastDrawTime = now;
    const lerpF = 1 - Math.exp(-14 * dt);
    const oY = -(window.scrollY % CELL);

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
      ctx.fillStyle = rgba(theme.fill, alpha);
      ctx.fillRect(col * CELL, row * CELL + oY, CELL, CELL);
    }

    // Hover cell + 3x3 neighbour glow. Manhattan-distance falloff so the
    // four orthogonal neighbours read brighter than the diagonals.
    if (hoverCol >= 0 && hoverRow >= 0) {
      ctx.fillStyle = rgba(theme.fill, HOVER_ALPHA);
      ctx.fillRect(hoverCol * CELL, hoverRow * CELL + oY, CELL, CELL);
      for (let dc = -1; dc <= 1; dc++) {
        for (let dr = -1; dr <= 1; dr++) {
          if (dc === 0 && dr === 0) continue;
          const nc = hoverCol + dc;
          const nr = hoverRow + dr;
          if (nc < 0 || nr < 0 || nc >= cols || nr >= rows) continue;
          const dist = Math.abs(dc) + Math.abs(dr);
          ctx.fillStyle = rgba(theme.fill, HOVER_ALPHA * (dist === 1 ? 0.35 : 0.15));
          ctx.fillRect(nc * CELL, nr * CELL + oY, CELL, CELL);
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
        ctx.fillStyle = rgba(theme.fill, a);
        ctx.fillRect(x * CELL, p.row * CELL + oY, CELL, CELL);
      }
      for (let y = 0; y < rows + 1; y++) {
        const dist = Math.abs(y - p.row);
        if (dist > reach) continue;
        const falloff = 1 - dist / Math.max(reach, 1);
        const a = 0.06 * falloff * fadeSq;
        ctx.fillStyle = rgba(theme.fill, a);
        ctx.fillRect(p.col * CELL, y * CELL + oY, CELL, CELL);
      }
    }

    // Drop any reference to an element that's been detached from the DOM
    // (e.g. a desktop icon that just got moved to trash + re-rendered).
    // getBoundingClientRect on a detached node returns 0,0,0,0 — which
    // would fling the crosshair targets to the top-left corner.
    if (hoveredEl && !hoveredEl.isConnected) hoveredEl = null;

    if (hoverCol < 0 || hoverRow < 0) return;

    const cursorX = hoverCol * CELL + CELL / 2;
    const cursorY = hoverRow * CELL + CELL / 2 + oY;

    if (hoveredEl) {
      // If the hovered element is an attached member of a window-group,
      // use the union rect of the whole cluster so the crosshair frames
      // the trio as a single entity. Detached members are excluded.
      let rect: { left: number; top: number; right: number; bottom: number } =
        hoveredEl.getBoundingClientRect();
      if (hoveredEl.matches && hoveredEl.matches(`${WINDOW_SEL}[group]:not([data-detached])`)) {
        const g = hoveredEl.getAttribute("group");
        const members = document.querySelectorAll(
          `${WINDOW_SEL}[group="${g}"]:not([data-detached]):not(.minimized)`,
        );
        if (members.length > 1) {
          let l = Infinity,
            t = Infinity,
            r = -Infinity,
            b = -Infinity;
          members.forEach((m) => {
            const mr = m.getBoundingClientRect();
            if (mr.left < l) l = mr.left;
            if (mr.top < t) t = mr.top;
            if (mr.right > r) r = mr.right;
            if (mr.bottom > b) b = mr.bottom;
          });
          rect = { left: l, top: t, right: r, bottom: b };
        }
      }
      const sOY = window.scrollY % CELL;
      crosshairTargets[0] = {
        x: Math.floor(rect.left / CELL) * CELL + CELL / 2,
        y: Math.floor((rect.top + sOY) / CELL) * CELL + CELL / 2 + oY,
      };
      crosshairTargets[1] = {
        x: Math.floor(rect.right / CELL) * CELL + CELL / 2,
        y: Math.floor((rect.top + sOY) / CELL) * CELL + CELL / 2 + oY,
      };
      crosshairTargets[2] = {
        x: Math.floor(rect.left / CELL) * CELL + CELL / 2,
        y: Math.floor((rect.bottom + sOY) / CELL) * CELL + CELL / 2 + oY,
      };
      crosshairTargets[3] = {
        x: Math.floor(rect.right / CELL) * CELL + CELL / 2,
        y: Math.floor((rect.bottom + sOY) / CELL) * CELL + CELL / 2 + oY,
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
    ctx.strokeStyle = rgba(theme.crosshair, 0.025);
    ctx.lineWidth = CELL;
    if (crosshairsActive || hoveredEl) {
      const xVals = [...new Set(crosshairs.map((ch) => Math.round(ch.x)))];
      const yVals = [...new Set(crosshairs.map((ch) => Math.round(ch.y)))];
      for (const x of xVals) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, H);
        ctx.stroke();
      }
      for (const y of yVals) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(W, y);
        ctx.stroke();
      }
    } else {
      ctx.beginPath();
      ctx.moveTo(cursorX, 0);
      ctx.lineTo(cursorX, H);
      ctx.moveTo(0, cursorY);
      ctx.lineTo(W, cursorY);
      ctx.stroke();
    }

    // Label - set targets and text
    let newLabelText;
    if (hoveredEl) {
      const rect = hoveredEl.getBoundingClientRect();
      const w = Math.round(rect.width / CELL);
      const h = Math.round(rect.height / CELL);
      newLabelText = `[${w}×${h}]`;
      if (hoveredEl.tagName === "CB-DOCK-ICON") {
        labelTargetX = rect.left - 2;
        labelTargetY = rect.top + 11;
        labelAlign = "right";
      } else if (hoveredEl.tagName === "H1") {
        labelTargetX = rect.left;
        labelTargetY = rect.top - 4;
        labelAlign = "left";
      } else {
        // Default: bottom-right corner, label below + right-aligned.
        // Flip to above if the rect hugs the bottom of the working area
        // (excludes the taskbar via reserved struts), or to left-aligned
        // if it hugs the right edge. The "below" check uses the working
        // area's bottom, not the viewport, so labels for bottom-anchored
        // popups (volume flyout, etc.) sit above the taskbar instead of
        // being clipped by it. Margin = 18px (label baseline + a bit).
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
      const halfW = window.innerWidth / 2;
      const halfH = window.innerHeight / 2;
      newLabelText = `[${hoverCol}, ${hoverRow + Math.floor(window.scrollY / CELL)}]`;
      ctx.font = "12px Workbench, monospace";
      const tw = ctx.measureText(newLabelText).width;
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
    if (getResizingWindow() || !hoveredEl) {
      labelX = labelTargetX;
      labelY = labelTargetY;
    } else {
      labelX += (labelTargetX - labelX) * lerpF;
      labelY += (labelTargetY - labelY) * lerpF;
    }

    ctx.fillStyle = rgba(theme.text, 0.5);
    ctx.font = "12px Workbench, monospace";
    ctx.textBaseline = "bottom";
    ctx.textAlign = "left";
    const fullWidth = ctx.measureText("M").width;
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
        ctx.save();
        ctx.translate(xCursor + (fullWidth * s) / 2, baseY);
        ctx.scale(s, s);
        ctx.textAlign = "center";
        ctx.fillText(ch.display, 0, 0);
        ctx.restore();
      }
      xCursor += fullWidth * s;
    }
  }

  return { start, stop, isActive };
}
