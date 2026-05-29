// Paint pass — emits canvas commands for each widget type. Colors are
// resolved from the cb-window's CSS custom properties (--c-fg,
// --c-accent, --bg-window, --bg-button) so light/dark theme switches
// without per-widget conditionals. The host element is passed in for
// getComputedStyle; CSS custom properties inherit through the shadow
// boundary so the canvas sees the same tokens as DOM siblings.

export function paintTree(ctx, root, host, logicalW, logicalH) {
  ctx.fillStyle = readToken(host, "--bg-window") || "#ffffff";
  ctx.fillRect(0, 0, logicalW, logicalH);

  for (const c of root.children) paintNode(ctx, c, host);
}

function paintNode(ctx, node, host) {
  switch (node.type) {
    case "vstack":
    case "hstack":
    case "grid":
      for (const c of node.children) paintNode(ctx, c, host);
      break;
    case "label":
      paintLabel(ctx, node, host);
      break;
    case "button":
      paintButton(ctx, node, host);
      break;
  }
}

function paintLabel(ctx, node, host) {
  const { x, y, w, h, props } = node;
  const text = props.text == null ? "" : String(props.text);
  const variant = props.variant;

  if (variant === "display") {
    ctx.fillStyle = colorAccent(host, 0.04);
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = colorAccent(host, 0.3);
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

    ctx.fillStyle = colorFG(host, 0.9);
    ctx.font = '26px "Bitcount Single Ink", "VT323", monospace';
    ctx.textAlign = "right";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x + w - 10, y + h / 2);
  } else {
    ctx.fillStyle = colorFG(host, 0.9);
    ctx.font = '14px "VT323", monospace';
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(text, x, y);
  }
}

function paintButton(ctx, node, host) {
  const { x, y, w, h, props } = node;
  const label = props.label == null ? "" : String(props.label);
  const variant = props.variant;
  const isActive = !!props.active;
  const isHover = !!props._hover;
  const isPress = !!props._press;

  let bg = readToken(host, "--bg-button") || "#dddddd";
  if (variant === "op") bg = colorAccent(host, 0.07);
  if (variant === "eq") bg = colorAccent(host, 0.18);
  if (variant === "op" && isActive) bg = colorAccent(host, 0.28);
  if (isHover && !isActive) bg = colorAccent(host, variant === "eq" ? 0.28 : 0.16);
  if (isPress) bg = colorAccent(host, 0.22);

  ctx.fillStyle = bg;
  ctx.fillRect(x, y, w, h);
  ctx.strokeStyle = colorAccent(host, 0.4);
  ctx.lineWidth = 1;
  ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);

  ctx.fillStyle = colorFG(host, isActive ? 1 : 0.9);
  const weight = variant === "op" || variant === "eq" ? "600 " : "";
  ctx.font = `${weight}18px "VT323", monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, x + w / 2, y + h / 2);
}

function readToken(el, name) {
  return getComputedStyle(el).getPropertyValue(name).trim();
}
function colorFG(el, a = 1) {
  const t = readToken(el, "--c-fg");
  return t ? `rgb(${t} / ${a})` : `rgb(20 20 20 / ${a})`;
}
function colorAccent(el, a = 1) {
  const t = readToken(el, "--c-accent");
  return t ? `rgb(${t} / ${a})` : `rgb(30 100 200 / ${a})`;
}
