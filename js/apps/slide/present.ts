// The fullscreen presentation overlay, appended to <body> (outside the
// slide window's shadow root, so its CSS must be global — not the
// shadow-adopted style.css; ensureOverlayCss adopts present.css into
// document.adoptedStyleSheets once).
//
// DOM-typed driver for the fullscreen overlay and printable export pages:
// checked with the real `dom` lib by tsconfig.drivers.json (whose `files`
// list also exempts it from the no-DOM gate), zero `any`. The win/entry
// shapes are slide-window.ts's own exported types (`import type` only, so
// this doesn't create a runtime import cycle with its caller).

import { renderCard } from "./render.ts";
import { executeLink } from "./link.ts";
import { bgForCard } from "./model.ts";
import { playTransition } from "./transition.ts";
import { createScriptSession } from "./script.ts";
import { importCss } from "../../css-import.ts";

import { slideWindowInstanceKey, type SlideWin } from "./slide-window.ts";
import { getWindowInstance } from "../../window-manager/window-instance.ts";
import type { SlideBackground, SlideLink, SlideObj, SlideStack } from "./slide-types.ts";

// The window handle startPresentation actually needs: a mounted Slide
// A mounted Slide window whose registry record holds the live entry.
export type PresentWin = SlideWin;

// The overlay is appended to <body>, outside the slide window's shadow root,
// so its CSS must be global — not the shadow-adopted style.css. Adopt the
// .slide-present-overlay-scoped sheet into document.adoptedStyleSheets once.
let overlayCssAdopted = false;

function closestElement(target: EventTarget | null, selector: string): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const match = target.closest(selector);
  return match instanceof HTMLElement ? match : null;
}
async function ensureOverlayCss(): Promise<void> {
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

export function startPresentation(win: PresentWin): void {
  void ensureOverlayCss();
  const entry = getWindowInstance(win, slideWindowInstanceKey);
  if (!entry) return;
  const liveEntry = entry;
  const { stack } = liveEntry;
  if (!stack) return;
  let idx = stack.current;

  const overlay = document.createElement("div");
  overlay.className = "slide-present-overlay";

  const card = document.createElement("div");
  card.className = "slide-card";
  overlay.appendChild(card);
  document.body.appendChild(overlay);

  function fit(): void {
    const scaleX = window.innerWidth / stack!.width;
    const scaleY = window.innerHeight / stack!.height;
    const scale = Math.min(scaleX, scaleY) * 0.95;
    card.style.transform = `scale(${scale})`;
  }

  function paintCurrent(): void {
    const c = stack!.cards[idx];
    renderCard(card, c, bgForCard(stack!, c) as SlideBackground, {
      mode: "present",
      width: stack!.width,
      height: stack!.height,
    });
  }

  function gotoIndex(i: number): void {
    const prev = idx;
    idx = Math.max(0, Math.min(i, stack!.cards.length - 1));
    stack!.current = idx;
    paintCurrent();
    if (idx !== prev) playTransition(card, stack!.cards[idx].transition || "none");
  }

  // One persistent VM for the whole presentation, so script state (the G
  // map) survives across clicks. Disposed in close(); built on first script.
  const scripts = createScriptSession({
    go: (i: number) => gotoIndex(i),
    count: stack.cards.length,
    current: () => idx,
  });

  fit();
  paintCurrent();
  window.addEventListener("resize", fit);

  card.addEventListener("click", (e: MouseEvent) => {
    const btnEl = closestElement(e.target, ".slide-obj-button");
    if (!btnEl) return;
    const layer = btnEl.dataset.layer;
    const c = stack!.cards[idx];
    const objs: SlideObj[] =
      layer === "bg" ? (bgForCard(stack, c) as SlideBackground).objects : c.objects;
    const obj = objs.find((o) => o.id === btnEl.dataset.id);
    if (!obj?.link) return;
    const link: SlideLink = obj.link;
    // For in-stack nav, drive local idx so we don't re-render the
    // author window mid-presentation. For url/file, defer to executeLink.
    if (link.kind === "rel") {
      const i = idx,
        d = link.dir;
      gotoIndex(
        d === "next"
          ? Math.min(i + 1, stack!.cards.length - 1)
          : d === "prev"
            ? Math.max(i - 1, 0)
            : d === "first"
              ? 0
              : d === "last"
                ? stack!.cards.length - 1
                : i,
      );
    } else if (link.kind === "card") {
      gotoIndex(link.index);
    } else if (link.kind === "script") {
      scripts.run(link.src);
    } else {
      executeLink(win, link);
    }
  });

  const onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowRight" || e.key === " ") gotoIndex(idx + 1);
    else if (e.key === "ArrowLeft") gotoIndex(idx - 1);
    else if (e.key === "Home") gotoIndex(0);
    else if (e.key === "End") gotoIndex(stack!.cards.length - 1);
  };
  window.addEventListener("keydown", onKey);

  function close(): void {
    window.removeEventListener("keydown", onKey);
    window.removeEventListener("resize", fit);
    scripts.dispose();
    overlay.remove();
    liveEntry.goto(idx);
  }
  overlay.addEventListener("click", (e: MouseEvent) => {
    if (e.target === overlay) close();
  });
}

export async function exportPresentationPdf(stack: SlideStack): Promise<unknown> {
  await ensureOverlayCss();
  const { pdfFromElementPages } = await import("../../export-pdf.ts");
  const holder = document.createElement("div");
  holder.className = "slide-present-overlay";
  holder.style.cssText =
    "position:absolute;left:-100000px;top:0;display:block;pointer-events:none;background:#fff;";
  document.body.append(holder);
  try {
    const pages: HTMLElement[] = [];
    for (const card of stack.cards) {
      const background = bgForCard(stack, card) as SlideBackground | null;
      const page = document.createElement("div");
      page.className = "slide-card";
      holder.append(page);
      renderCard(page, card, background, {
        mode: "present",
        width: stack.width,
        height: stack.height,
      });
      await drawPaintLayer(page, "bg", background?.paint);
      await drawPaintLayer(page, "card", card.paint);
      pages.push(page);
    }
    return await pdfFromElementPages(pages, { background: "#ffffff" });
  } finally {
    holder.remove();
  }
}

function drawPaintLayer(
  card: HTMLElement,
  layer: string,
  dataUrl: string | undefined,
): Promise<void> {
  if (!dataUrl) return Promise.resolve();
  const canvas = card.querySelector<HTMLCanvasElement>(`canvas.slide-paint[data-layer="${layer}"]`);
  if (!canvas) return Promise.resolve();
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      try {
        canvas.getContext("2d")?.drawImage(image, 0, 0);
      } catch {
        // A malformed legacy paint layer should not prevent the remaining pages exporting.
      }
      resolve();
    };
    image.onerror = () => resolve();
    image.src = dataUrl;
  });
}
