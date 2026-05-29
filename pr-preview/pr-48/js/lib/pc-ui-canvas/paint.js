// Paint pass — emits canvas commands per widget. All styling comes from
// theme.json via theme.js. No CSS, no DOM, no host probe. Apps register
// variants via defineApp's `theme` config; the canvas backend is
// stylistically self-contained.

import { resolveStyle, resolveColor } from "./theme.js";

export function paintTree(ctx, root, logicalW, logicalH) {
  const windowStyle = resolveStyle("window", null, null);
  ctx.fillStyle = resolveColor(windowStyle.background) || "#ffffff";
  ctx.fillRect(0, 0, logicalW, logicalH);

  for (const c of root.children) paintNode(ctx, c);
}

function paintNode(ctx, node) {
  switch (node.type) {
    case "vstack":
    case "hstack":
    case "grid":
      for (const c of node.children) paintNode(ctx, c);
      break;
    case "label":
      paintLabel(ctx, node);
      break;
    case "button":
      paintButton(ctx, node);
      break;
  }
}

function fillRectIfSet(ctx, color, x, y, w, h) {
  const c = resolveColor(color);
  if (!c) return;
  ctx.fillStyle = c;
  ctx.fillRect(x, y, w, h);
}

function strokeBorderIfSet(ctx, border, x, y, w, h) {
  if (!border) return;
  const c = resolveColor(border.color);
  if (!c) return;
  ctx.strokeStyle = c;
  ctx.lineWidth = border.width || 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
}

function fontString(style) {
  return `${style.fontWeight || "normal"} ${style.fontSize}px ${style.fontFamily}`;
}

function paintLabel(ctx, node) {
  const { x, y, w, h, props } = node;
  const text = props.text == null ? "" : String(props.text);
  const style = resolveStyle("label", props.variant, null);

  fillRectIfSet(ctx, style.background, x, y, w, h);
  strokeBorderIfSet(ctx, style.border, x, y, w, h);

  ctx.fillStyle = resolveColor(style.color) || "#000";
  ctx.font = fontString(style);
  ctx.textBaseline = "middle";

  const pad = style.padding || {};
  if (style.textAlign === "right") {
    ctx.textAlign = "right";
    ctx.fillText(text, x + w - (pad.right || 0), y + h / 2);
  } else if (style.textAlign === "center") {
    ctx.textAlign = "center";
    ctx.fillText(text, x + w / 2, y + h / 2);
  } else {
    ctx.textAlign = "left";
    ctx.fillText(text, x + (pad.left || 0), y + h / 2);
  }
}

function paintButton(ctx, node) {
  const { x, y, w, h, props } = node;
  const label = props.label == null ? "" : String(props.label);
  const isActive = !!props.active;
  const isHover = !!props._hover;
  const isPress = !!props._press;
  const style = resolveStyle("button", props.variant, isActive ? "is-active" : null);

  // :hover / :active pseudo-classes can't be expressed in the theme
  // (no event-driven state), so press/hover apply a generic accent
  // wash on top of the resolved variant bg.
  let bg = style.background;
  if (isPress) bg = "$accent/0.22";
  else if (isHover && !isActive) bg = "$accent/0.16";

  fillRectIfSet(ctx, bg, x, y, w, h);
  strokeBorderIfSet(ctx, style.border, x, y, w, h);

  ctx.fillStyle = resolveColor(style.color) || "#000";
  ctx.font = fontString(style);
  ctx.textAlign = style.textAlign || "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, x + w / 2, y + h / 2);
}
