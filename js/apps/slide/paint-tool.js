import { stampLine, strokeRect, strokeEllipse, floodFill } from "../../pixel-draw.js";

const ERASER = "#ffffff";

// `root` is the window's content root (a ShadowRoot for isolated windows)
// so the toolbar + card queries pierce the boundary.
export function attachPaintTool(win, root, { scheduleSave }) {
  const cardEl = root.querySelector(".slide-card");
  const subbar = root.querySelector(".slide-paint-toolbar");
  // slide-paint-active lives on the shadow host (cb-body) so the
  // shadow-adopted CSS reacts to it via :host(.slide-paint-active).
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

  root.querySelectorAll(".slide-paint-tool").forEach((b) => {
    b.addEventListener("click", () => {
      ptool = b.dataset.ptool;
      subbar.querySelectorAll("button").forEach((x) => {
        if (x.dataset.ptool === ptool) x.setAttribute("data-active", "");
        else x.removeAttribute("data-active");
      });
    });
  });
  subbar
    .querySelector(".slide-paint-color")
    ?.addEventListener("input", (e) => (color = e.target.value));
  subbar
    .querySelector(".slide-paint-size")
    ?.addEventListener("input", (e) => (size = Number(e.target.value)));

  function activate() {
    if (active) return;
    active = true;
    host.classList.add("slide-paint-active");
    const layer = win._instance.editLayer;
    const canvas = /** @type {HTMLCanvasElement | null} */ (
      cardEl.querySelector(`canvas.slide-paint[data-layer="${layer}"]`)
    );
    if (!canvas) {
      active = false;
      host.classList.remove("slide-paint-active");
      return;
    }
    ctx = canvas.getContext("2d");
    // Set pencil as default active paint tool.
    subbar.querySelectorAll("button").forEach((x) => {
      if (x.dataset.ptool === ptool) x.setAttribute("data-active", "");
      else x.removeAttribute("data-active");
    });
  }

  function deactivate() {
    if (!active) return;
    active = false;
    host.classList.remove("slide-paint-active");
    commit();
  }

  async function commit() {
    const layer = win._instance.editLayer;
    const canvas = /** @type {HTMLCanvasElement | null} */ (
      cardEl.querySelector(`canvas.slide-paint[data-layer="${layer}"]`)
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
