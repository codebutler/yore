// Paint pass — emits canvas commands for each widget. Variant styling
// comes from the same CSS the DOM backend uses: at paint time we probe
// a hidden element with the right `.pcui-<widget>--<variant>` class
// inside the cb-body shadow root (where the library + app sheets are
// already adopted), read its computed style, and draw accordingly.
// Library variants, app variants — everything resolves the same way,
// with no widget/variant names in paint code. Pseudo-classes (:hover,
// :active) can't be probed; we apply a small imperative tint for those.

const ROOT_PROBES = new WeakMap();

function getProbeContainer(host) {
  const root = /** @type {ShadowRoot|Document} */ (host.getRootNode());
  let probes = ROOT_PROBES.get(root);
  if (!probes) {
    const container = document.createElement("div");
    container.style.cssText =
      "position:absolute;visibility:hidden;pointer-events:none;width:0;height:0;overflow:hidden;";
    /** @type {any} */ (root).appendChild(container);
    probes = { container, cache: new Map() };
    ROOT_PROBES.set(root, probes);
  }
  return probes;
}

function probeStyle(host, widget, variant, stateClass) {
  const { container, cache } = getProbeContainer(host);
  const key = `${widget}|${variant || ""}|${stateClass || ""}`;
  const cached = cache.get(key);
  if (cached) return cached;

  const tag = widget === "button" ? "button" : "span";
  const el = document.createElement(tag);
  el.className =
    `pcui-${widget}` +
    (variant ? ` pcui-${widget}--${variant}` : "") +
    (stateClass ? ` ${stateClass}` : "");
  container.appendChild(el);
  const cs = getComputedStyle(el);
  const style = {
    bg: cs.backgroundColor,
    fg: cs.color,
    borderColor: cs.borderColor,
    borderWidth: parseFloat(cs.borderTopWidth) || 0,
    fontSize: parseFloat(cs.fontSize) || 14,
    fontWeight: cs.fontWeight,
    fontFamily: cs.fontFamily || '"VT323", monospace',
    textAlign: cs.textAlign,
    paddingLeft: parseFloat(cs.paddingLeft) || 0,
    paddingRight: parseFloat(cs.paddingRight) || 0,
  };
  container.removeChild(el);
  cache.set(key, style);
  return style;
}

function isTransparent(color) {
  if (!color) return true;
  if (color === "transparent") return true;
  // rgba(…, 0) or rgb(0 0 0 / 0)
  const m = color.match(/[\d.]+/g);
  if (!m) return true;
  // 4 components, last is alpha
  if (m.length >= 4 && parseFloat(m[3]) === 0) return true;
  return false;
}

function tintAccent(host, base, alpha) {
  // Overlay accent at the given alpha — used for :hover / :active
  // approximations that we can't probe. Simple: just return accent at
  // alpha; the canvas backend isn't expected to match DOM pixel-for-pixel.
  const accent = getComputedStyle(host).getPropertyValue("--c-accent").trim();
  return accent ? `rgb(${accent} / ${alpha})` : base;
}

export function paintTree(ctx, root, host, logicalW, logicalH) {
  ctx.fillStyle = getComputedStyle(host).getPropertyValue("--bg-window").trim() || "#ffffff";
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
  const style = probeStyle(host, "label", props.variant, null);

  if (!isTransparent(style.bg)) {
    ctx.fillStyle = style.bg;
    ctx.fillRect(x, y, w, h);
  }
  if (style.borderWidth > 0 && !isTransparent(style.borderColor)) {
    ctx.strokeStyle = style.borderColor;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }

  ctx.fillStyle = style.fg;
  ctx.font = `${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
  ctx.textBaseline = "middle";
  if (style.textAlign === "right") {
    ctx.textAlign = "right";
    ctx.fillText(text, x + w - (style.paddingRight || 0), y + h / 2);
  } else if (style.textAlign === "center") {
    ctx.textAlign = "center";
    ctx.fillText(text, x + w / 2, y + h / 2);
  } else {
    ctx.textAlign = "left";
    ctx.fillText(text, x + (style.paddingLeft || 0), y + h / 2);
  }
}

function paintButton(ctx, node, host) {
  const { x, y, w, h, props } = node;
  const label = props.label == null ? "" : String(props.label);
  const isActive = !!props.active;
  const isHover = !!props._hover;
  const isPress = !!props._press;

  const style = probeStyle(host, "button", props.variant, isActive ? "is-active" : null);
  let bg = style.bg;
  if (isPress) bg = tintAccent(host, bg, 0.22);
  else if (isHover && !isActive) bg = tintAccent(host, bg, 0.16);

  ctx.fillStyle = bg;
  ctx.fillRect(x, y, w, h);
  if (style.borderWidth > 0 && !isTransparent(style.borderColor)) {
    ctx.strokeStyle = style.borderColor;
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
  }

  ctx.fillStyle = style.fg;
  ctx.font = `${style.fontWeight} ${style.fontSize}px ${style.fontFamily}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(label, x + w / 2, y + h / 2);
}
