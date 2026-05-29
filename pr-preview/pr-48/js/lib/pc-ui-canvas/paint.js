// Paint pass — emits canvas commands per widget. Styling comes from
// shared pc-ui-recipes (the same recipes the DOM backend resolves to
// CSS via emotion). Canvas:
//   1. Calls the recipe with the current variant/size props → merged
//      style object (with Emotion-shaped state branches preserved).
//   2. Applies state branches (`&:hover` / `&:active` / `&.is-active`)
//      based on its own hover/press/active flags.
//   3. Resolves `var(--c-X)` refs to active palette values.
//   4. Draws via ctx.* calls.
// No DOM probe, no CSS adoption. Tokens live in js/lib/pc-ui-recipes/tokens.js.

import { buttonRecipe } from "../pc-ui-recipes/button.js";
import { labelRecipe } from "../pc-ui-recipes/label.js";
import { activeTokens, resolveVarRefs } from "../pc-ui-recipes/tokens.js";

export function paintTree(ctx, root, logicalW, logicalH) {
  const palette = activeTokens();
  // Window background — read directly from the bg-window token.
  ctx.fillStyle = palette["bg-window"] || "#ffffff";
  ctx.fillRect(0, 0, logicalW, logicalH);

  for (const c of root.children) paintNode(ctx, c, palette);
}

function paintNode(ctx, node, palette) {
  switch (node.type) {
    case "vstack":
    case "hstack":
    case "grid":
      for (const c of node.children) paintNode(ctx, c, palette);
      break;
    case "label":
      paintLabel(ctx, node, palette);
      break;
    case "button":
      paintButton(ctx, node, palette);
      break;
  }
}

// Apply Emotion-style state branches in order: hover, press, active.
// Each branch is a partial style object that overrides the base.
function applyState(style, { hover, press, active }) {
  let merged = { ...style };
  if (hover && style["&:hover"]) merged = { ...merged, ...style["&:hover"] };
  if (press && style["&:active"]) merged = { ...merged, ...style["&:active"] };
  if (active && style["&.is-active"]) merged = { ...merged, ...style["&.is-active"] };
  return merged;
}

function color(value, palette, fallback) {
  if (value == null) return fallback;
  return resolveVarRefs(value, palette) || fallback;
}

function parseLen(v, fallback) {
  if (typeof v === "number") return v;
  if (typeof v === "string") {
    const n = parseFloat(v);
    return isNaN(n) ? fallback : n;
  }
  return fallback;
}

// "1px solid rgb(var(--c-accent) / 0.4)" → { width: 1, color: "rgb(40 70 140 / 0.4)" }
function parseBorder(value, palette) {
  if (!value || typeof value !== "string") return null;
  const m = value.match(/^(\d+(?:\.\d+)?)px\s+(\w+)\s+(.+)$/);
  if (!m) return null;
  return { width: parseFloat(m[1]), style: m[2], color: resolveVarRefs(m[3], palette) };
}

// "8px 10px" → { top: 8, right: 10, bottom: 8, left: 10 }
// "8px"       → all 8
// "8px 10px 4px 6px" → top/right/bottom/left
function parsePadding(value) {
  if (value == null) return { top: 0, right: 0, bottom: 0, left: 0 };
  const parts = String(value)
    .split(/\s+/)
    .map((p) => parseFloat(p) || 0);
  if (parts.length === 1)
    return { top: parts[0], right: parts[0], bottom: parts[0], left: parts[0] };
  if (parts.length === 2)
    return { top: parts[0], right: parts[1], bottom: parts[0], left: parts[1] };
  if (parts.length === 3)
    return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[1] };
  return { top: parts[0], right: parts[1], bottom: parts[2], left: parts[3] };
}

function fontString(style) {
  const weight = style.fontWeight ?? "normal";
  const size = parseLen(style.fontSize, 14);
  const family = style.fontFamily ?? '"VT323", monospace';
  return `${weight} ${size}px ${family}`;
}

function paintBg(ctx, style, palette, x, y, w, h) {
  if (!style.background) return;
  const bg = color(style.background, palette, null);
  if (!bg) return;
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, w, h);
}

function paintBorder(ctx, style, palette, x, y, w, h) {
  const b = parseBorder(style.border, palette);
  if (!b || b.width <= 0) return;
  ctx.strokeStyle = b.color;
  ctx.lineWidth = b.width;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
}

function paintLabel(ctx, node, palette) {
  const { x, y, w, h, props } = node;
  const text = props.text == null ? "" : String(props.text);
  const style = labelRecipe({ variant: props.variant });

  paintBg(ctx, style, palette, x, y, w, h);
  paintBorder(ctx, style, palette, x, y, w, h);

  ctx.fillStyle = color(style.color, palette, "#000");
  ctx.font = fontString(style);
  ctx.textBaseline = "middle";

  const pad = parsePadding(style.padding);
  const align = style.textAlign || "left";
  if (align === "right") {
    ctx.textAlign = "right";
    ctx.fillText(text, x + w - pad.right, y + h / 2);
  } else if (align === "center") {
    ctx.textAlign = "center";
    ctx.fillText(text, x + w / 2, y + h / 2);
  } else {
    ctx.textAlign = "left";
    ctx.fillText(text, x + pad.left, y + h / 2);
  }
}

function paintButton(ctx, node, palette) {
  const { x, y, w, h, props } = node;
  const label = props.label == null ? "" : String(props.label);
  const baseStyle = buttonRecipe({ variant: props.variant });
  const style = applyState(baseStyle, {
    hover: !!props._hover,
    press: !!props._press,
    active: !!props.active,
  });

  paintBg(ctx, style, palette, x, y, w, h);
  paintBorder(ctx, style, palette, x, y, w, h);

  ctx.fillStyle = color(style.color, palette, "#000");
  ctx.font = fontString(style);
  ctx.textAlign = style.textAlign || "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, x + w / 2, y + h / 2);
}
