import { stampLine, strokeRect, strokeEllipse, floodFill } from "../../pixel-draw.js";

const ERASER = "#ffffff";

// `root` is the window's content root (a ShadowRoot for isolated windows)
// so the toolbar + card queries pierce the boundary.
export function attachPaintTool(win, root, { scheduleSave }) {
  const cardEl = root.querySelector('[data-slide="card"]');
  const subbar = root.querySelector('[data-slide="paint-toolbar"]');
  // Host (cb-body) carries data-paint-active="1" while paint mode is on.
  // We toggle it imperatively + drive the visual side-effects (sub-toolbar
  // visibility, object pointer-events, card cursor) right next to it —
  // there's no CSS hook anymore, so no other shadow-adopted sheet to react.
  const host = /** @type {HTMLElement} */ (root.host || win);
  let ptool = "pencil";
  let color = "#000000";
  let size = 1;
  let active = false;
  let ctx = null;
  let drawing = false;
  let lastX = 0,
    lastY = 0;
  let startX = 0,
    startY = 0;
  let snapshot = null;

  root.querySelectorAll("[data-paint-tool]").forEach((b) => {
    b.addEventListener("click", () => {
      ptool = b.dataset.ptool;
      subbar.querySelectorAll("button").forEach((x) => {
        if (x.dataset.ptool === ptool) x.setAttribute("data-active", "true");
        else x.removeAttribute("data-active");
      });
    });
  });
  subbar
    .querySelector('[data-slide="paint-color"]')
    ?.addEventListener("input", (e) => (color = e.target.value));
  subbar
    .querySelector('[data-slide="paint-size"]')
    ?.addEventListener("input", (e) => (size = Number(e.target.value)));

  function activate() {
    if (active) return;
    active = true;
    host.dataset.paintActive = "1";
    // Show the paint sub-toolbar and lock the card into paint-cursor mode.
    // While in paint mode, slide-obj layers are click-through so the paint
    // strokes go to the canvas underneath (former .slide-paint-active .slide-obj
    // pointer-events: none rule).
    subbar.style.display = "flex";
    cardEl.style.cursor = "var(--cursor-crosshair)";
    setObjectsClickable(false);
    const layer = win._instance.editLayer;
    const canvas = /** @type {HTMLCanvasElement | null} */ (
      cardEl.querySelector(`canvas[data-paint][data-layer="${layer}"]`)
    );
    if (!canvas) {
      active = false;
      host.dataset.paintActive = "0";
      subbar.style.display = "";
      cardEl.style.cursor = "";
      setObjectsClickable(true);
      return;
    }
    ctx = canvas.getContext("2d");
    // Set pencil as default active paint tool.
    subbar.querySelectorAll("button").forEach((x) => {
      if (x.dataset.ptool === ptool) x.setAttribute("data-active", "true");
      else x.removeAttribute("data-active");
    });
  }

  function deactivate() {
    if (!active) return;
    active = false;
    delete host.dataset.paintActive;
    subbar.style.display = "";
    cardEl.style.cursor = "";
    setObjectsClickable(true);
    commit();
  }

  // Toggle pointer-events on every object in the current card so paint
  // strokes either reach the canvas underneath (false) or buttons / text
  // catch clicks normally (true).
  function setObjectsClickable(clickable) {
    cardEl.querySelectorAll("[data-obj]").forEach((el) => {
      /** @type {HTMLElement} */ (el).style.pointerEvents = clickable ? "" : "none";
    });
  }

  async function commit() {
    const layer = win._instance.editLayer;
    const canvas = /** @type {HTMLCanvasElement | null} */ (
      cardEl.querySelector(`canvas[data-paint][data-layer="${layer}"]`)
    );
    if (!canvas) return;
    const { stack } = win._instance;
    const dataURL = canvas.toDataURL("image/png");
    if (layer === "bg") {
      const { bgForCard } = await import("./model.js");
      bgForCard(stack, stack.cards[stack.current]).paint = dataURL;
    } else {
      stack.cards[stack.current].paint = dataURL;
    }
    scheduleSave(win);
  }

  cardEl.addEventListener("pointerdown", (e) => {
    if (!active) return;
    const r = cardEl.getBoundingClientRect();
    const x = Math.round(e.clientX - r.left);
    const y = Math.round(e.clientY - r.top);
    drawing = true;
    lastX = startX = x;
    lastY = startY = y;
    const c = ptool === "eraser" ? ERASER : color;
    if (ptool === "pencil" || ptool === "brush" || ptool === "eraser") {
      const s = ptool === "pencil" ? 1 : size;
      stampLine(ctx, x, y, x, y, c, s);
    } else if (ptool === "line" || ptool === "rect" || ptool === "ellipse") {
      snapshot = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
    } else if (ptool === "fill") {
      floodFill(ctx, x, y, c);
      drawing = false;
      commit();
    }
  });

  window.addEventListener("pointermove", (e) => {
    if (!drawing || !active) return;
    const r = cardEl.getBoundingClientRect();
    const x = Math.round(e.clientX - r.left);
    const y = Math.round(e.clientY - r.top);
    const c = ptool === "eraser" ? ERASER : color;
    if (ptool === "pencil" || ptool === "brush" || ptool === "eraser") {
      const s = ptool === "pencil" ? 1 : size;
      stampLine(ctx, lastX, lastY, x, y, c, s);
      lastX = x;
      lastY = y;
    } else if (ptool === "line" || ptool === "rect" || ptool === "ellipse") {
      ctx.putImageData(snapshot, 0, 0);
      if (ptool === "line") stampLine(ctx, startX, startY, x, y, c, size);
      if (ptool === "rect") strokeRect(ctx, startX, startY, x, y, c, size);
      if (ptool === "ellipse") strokeEllipse(ctx, startX, startY, x, y, c, size);
    }
  });

  window.addEventListener("pointerup", () => {
    if (!drawing) return;
    drawing = false;
    snapshot = null;
    commit();
  });

  return { activate, deactivate };
}
