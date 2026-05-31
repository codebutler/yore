import { renderCard } from "./render.js";
import { executeLink } from "./link.js";
import { bgForCard } from "./model.js";
import { playTransition } from "./transition.js";
import { runScript } from "./script.js";
import { importCss } from "../../css-import.js";

// The overlay is appended to <body>, outside the slide window's shadow root,
// so its CSS must be global — not the shadow-adopted style.css. Adopt the
// .slide-present-overlay-scoped sheet into document.adoptedStyleSheets once.
let overlayCssAdopted = false;
async function ensureOverlayCss() {
  if (overlayCssAdopted) return;
  overlayCssAdopted = true;
  try {
    const sheet = await importCss(import.meta.url, "./present.css");
    if (!document.adoptedStyleSheets.includes(sheet)) {
      document.adoptedStyleSheets.push(sheet);
    }
  } catch (e) {
    console.error("[slide] present.css load failed:", e);
  }
}

export function startPresentation(win) {
  ensureOverlayCss();
  const { stack } = win._instance;
  let idx = stack.current;

  const overlay = document.createElement("div");
  overlay.className = "slide-present-overlay";

  const card = document.createElement("div");
  // Data-attribute marker matches present.css's `[data-slide="card"]`
  // selector. render.js paints inline styles onto everything it appends
  // (objects, canvases, shape SVGs) so the overlay sheet only has to
  // style the backdrop + card-container box.
  card.dataset.slide = "card";
  overlay.appendChild(card);
  document.body.appendChild(overlay);

  function fit() {
    const scaleX = window.innerWidth / stack.width;
    const scaleY = window.innerHeight / stack.height;
    const scale = Math.min(scaleX, scaleY) * 0.95;
    card.style.transform = `scale(${scale})`;
  }

  function paintCurrent() {
    const c = stack.cards[idx];
    renderCard(card, c, bgForCard(stack, c), {
      mode: "present",
      width: stack.width,
      height: stack.height,
    });
  }

  function gotoIndex(i) {
    const prev = idx;
    idx = Math.max(0, Math.min(i, stack.cards.length - 1));
    stack.current = idx;
    paintCurrent();
    if (idx !== prev) playTransition(card, stack.cards[idx].transition);
  }

  fit();
  paintCurrent();
  window.addEventListener("resize", fit);

  card.addEventListener("click", (e) => {
    const btnEl = /** @type {HTMLElement | null} */ (
      /** @type {HTMLElement} */ (e.target).closest('[data-kind="button"]')
    );
    if (!btnEl) return;
    const layer = btnEl.dataset.layer;
    const c = stack.cards[idx];
    const objs = layer === "bg" ? bgForCard(stack, c).objects : c.objects;
    const obj = objs.find((o) => o.id === btnEl.dataset.id);
    if (!obj?.link) return;
    // For in-stack nav, drive local idx so we don't re-render the
    // author window mid-presentation. For url/file, defer to executeLink.
    if (obj.link.kind === "rel") {
      const i = idx,
        d = obj.link.dir;
      gotoIndex(
        d === "next"
          ? Math.min(i + 1, stack.cards.length - 1)
          : d === "prev"
            ? Math.max(i - 1, 0)
            : d === "first"
              ? 0
              : d === "last"
                ? stack.cards.length - 1
                : i,
      );
    } else if (obj.link.kind === "card") {
      gotoIndex(obj.link.index);
    } else if (obj.link.kind === "script") {
      runScript(obj.link.src, {
        go: gotoIndex,
        count: stack.cards.length,
        current: () => idx,
        win,
      });
    } else {
      executeLink(win, obj.link);
    }
  });

  const onKey = (e) => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowRight" || e.key === " ") gotoIndex(idx + 1);
    else if (e.key === "ArrowLeft") gotoIndex(idx - 1);
    else if (e.key === "Home") gotoIndex(0);
    else if (e.key === "End") gotoIndex(stack.cards.length - 1);
  };
  window.addEventListener("keydown", onKey);

  function close() {
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("resize", fit);
    overlay.remove();
    win._instance.goto(idx);
  }
  overlay.addEventListener("click", (e) => {
    if (e.target === overlay) close();
  });
}
