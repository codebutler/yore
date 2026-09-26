// Renderer-private native realization for the Slide player.
//
// In-window Play, the fullscreen Present overlay and PDF export paint cards
// through the object/paint painters shared with the author view
// (slide-object-dom.ts / slide-paint.ts). Authoring lives in the DesignSurface
// composition; nothing here selects, drags or edits.

import type {
  SlideAction,
  SlideCard,
  SlideDocument,
  SlidePlayLink,
  SlidePlayNavigation,
  SlidePlayStop,
  SlideState,
  SlideResult,
} from "./renderer/slide-contract.ts";
import { pdfBytesFromElementPages } from "./pdf-raster.ts";

import { objectElement, slideObjectCss } from "./slide-object-dom.ts";
import { appendPaint } from "./slide-paint.ts";

const CARD_CSS = `
.slide-stage {
  flex: 1; overflow: auto; display: flex; align-items: center; justify-content: center;
  background: rgb(var(--c-fg) / 0.06); padding: 20px;
}
.slide-card-frame {
  position: relative; background: var(--bg-input);
  border: 1px solid rgb(var(--c-fg) / 0.3); box-shadow: 0 4px 12px rgb(0 0 0 / 0.2);
}
.slide-card { position: relative; overflow: hidden; }
.slide-stage.slide-play-active { padding: 0; background: #000; }
.slide-stage.slide-play-active .slide-card-frame { border: 0; box-shadow: none; }
.slide-card canvas.slide-paint { position: absolute; inset: 0; image-rendering: pixelated; }
${slideObjectCss()}
`;

const PRESENTATION_CSS = `
.slide-present-overlay {
  position: fixed; inset: 0; background: #000; z-index: 10000;
  display: flex; align-items: center; justify-content: center;
  cursor: var(--cursor-default);
}
.slide-present-overlay .slide-card {
  position: relative; background: #fff; transform-origin: center center; overflow: hidden;
}
.slide-present-overlay .slide-card canvas.slide-paint { position: absolute; inset: 0; image-rendering: pixelated; }
${slideObjectCss(".slide-present-overlay ")}
.slide-present-overlay .slide-obj-button { cursor: var(--cursor-pointer); }
`;

let presentationCssInstalled = false;

function installPresentationCss(): void {
  if (presentationCssInstalled) return;
  presentationCssInstalled = true;
  const style = document.createElement("style");
  style.textContent = PRESENTATION_CSS;
  document.head.append(style);
}

export interface SlideSurfaceCallbacks {
  readonly onPlayLink?: (link: SlidePlayLink) => void;
  readonly onPlayNavigation?: (navigation: SlidePlayNavigation) => void;
  readonly onPlayStop?: (stop: SlidePlayStop) => void;
}

interface Presentation {
  readonly overlay: HTMLDivElement;
  readonly card: HTMLDivElement;
  readonly document: SlideDocument;
  index: number;
  onKey: (event: KeyboardEvent) => void;
  onResize: () => void;
}

function transitionFrames(effect: string | undefined): Keyframe[] {
  if (effect === "dissolve") return [{ opacity: 0 }, { opacity: 1 }];
  if (effect === "wipe") return [{ clipPath: "inset(0 100% 0 0)" }, { clipPath: "inset(0 0 0 0)" }];
  if (effect === "iris")
    return [{ clipPath: "circle(0% at 50% 50%)" }, { clipPath: "circle(75% at 50% 50%)" }];
  return [];
}

function playTransition(card: HTMLElement, effect: string | undefined): void {
  const frames = transitionFrames(effect);
  if (!frames.length) return;
  try {
    void card.animate(frames, { duration: 320, easing: "ease-out" });
  } catch {
    /* Web Animations unavailable — fall back to an instant cut. */
  }
}

/** Paint one card (background layer under card layer) into `target`. */
function renderCard(
  target: HTMLDivElement,
  slideDocument: SlideDocument,
  index: number,
): Promise<void> {
  const card = slideDocument.cards[index];
  if (!card) return Promise.resolve();
  const background = slideDocument.backgrounds.find(
    (candidate) => candidate.id === card.backgroundId,
  );
  target.style.width = slideDocument.width + "px";
  target.style.height = slideDocument.height + "px";
  target.replaceChildren();
  const paints = [
    appendPaint(target, background?.paint, slideDocument.width, slideDocument.height, "background"),
  ];
  for (const object of background?.objects ?? [])
    target.append(objectElement(object, "background"));
  paints.push(appendPaint(target, card.paint, slideDocument.width, slideDocument.height, "card"));
  for (const object of card.objects) target.append(objectElement(object, "card"));
  return Promise.all(paints).then(() => {});
}

export class DomSlideSurface {
  readonly #host: HTMLElement;
  readonly #callbacks: SlideSurfaceCallbacks;
  readonly #stage: HTMLDivElement;
  readonly #frame: HTMLDivElement;
  readonly #card: HTMLDivElement;
  readonly #style: HTMLStyleElement;
  #state: SlideState;
  #lastDocument: SlideDocument | null = null;
  #lastCard = -1;
  #lastMode: SlideState["mode"] | null = null;
  #disposed = false;
  #presentation: Presentation | null = null;

  constructor(host: HTMLElement, state: SlideState, callbacks: SlideSurfaceCallbacks = {}) {
    this.#host = host;
    this.#callbacks = callbacks;
    this.#state = state;
    this.#style = document.createElement("style");
    this.#style.textContent = CARD_CSS;
    host.append(this.#style);
    this.#stage = document.createElement("div");
    this.#stage.className = "slide-stage";
    this.#frame = document.createElement("div");
    this.#frame.className = "slide-card-frame";
    this.#card = document.createElement("div");
    this.#card.className = "slide-card";
    this.#card.dataset.role = "card";
    this.#card.tabIndex = 0;
    this.#frame.append(this.#card);
    this.#stage.append(this.#frame);
    host.append(this.#stage);
    this.#card.addEventListener("click", (event) => this.#click(event));
    this.#card.addEventListener("keydown", (event) => this.#keyDown(event));
    this.update(state);
  }

  update(state: SlideState): void {
    if (this.#disposed) return;
    const shouldTransition =
      this.#lastMode === "present" && state.mode === "present" && state.card !== this.#lastCard;
    const needsRender =
      state.document !== this.#lastDocument ||
      state.card !== this.#lastCard ||
      state.mode !== this.#lastMode;
    this.#state = state;
    this.#stage.classList.toggle("slide-play-active", state.mode === "present");
    if (needsRender) void renderCard(this.#card, state.document, state.card);
    if (shouldTransition) playTransition(this.#card, this.#currentCard()?.transition);
    if (state.mode === "present" && this.#lastMode !== "present") this.#card.focus();
    this.#lastDocument = state.document;
    this.#lastCard = state.card;
    this.#lastMode = state.mode;
  }

  command(action: SlideAction): SlideResult {
    if (this.#disposed) return { type: "none" };
    if (action.type === "focus") this.#card.focus();
    else if (action.type === "start-presentation")
      this.#startPresentation(action.document, action.card);
    else if (action.type === "navigate-presentation") this.#navigatePresentation(action.card);
    else if (action.type === "stop-presentation") this.#stopPresentation();
    else if (action.type === "export-pdf") {
      return {
        type: "bytes-task",
        value: this.#exportPdf(action.document),
      };
    }
    return { type: "none" };
  }

  focus(): void {
    if (!this.#disposed) this.#card.focus();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#stopPresentation(false);
    this.#host.replaceChildren();
  }

  #document(): SlideDocument {
    return this.#state.document;
  }

  #navigatePresentation(index: number): void {
    const presentation = this.#presentation;
    if (!presentation) return;
    const next = Math.max(0, Math.min(Math.floor(index), presentation.document.cards.length - 1));
    if (next === presentation.index) return;
    presentation.index = next;
    void renderCard(presentation.card, presentation.document, next);
    playTransition(presentation.card, presentation.document.cards[next]?.transition);
    this.#callbacks.onPlayNavigation?.({ card: next });
  }

  #startPresentation(slideDocument: SlideDocument, card: number): void {
    this.#stopPresentation(false);
    if (!slideDocument.cards.length) return;
    installPresentationCss();
    const overlay = document.createElement("div");
    overlay.className = "slide-present-overlay";
    const presentationCard = document.createElement("div");
    presentationCard.className = "slide-card";
    overlay.append(presentationCard);
    document.body.append(overlay);
    const presentation: Presentation = {
      overlay,
      card: presentationCard,
      document: slideDocument,
      index: Math.max(0, Math.min(Math.floor(card), slideDocument.cards.length - 1)),
      onKey: () => {},
      onResize: () => {},
    };
    presentation.onResize = () => {
      const scaleX = window.innerWidth / slideDocument.width;
      const scaleY = window.innerHeight / slideDocument.height;
      presentationCard.style.transform = `scale(${Math.min(scaleX, scaleY) * 0.95})`;
    };
    presentation.onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") this.#stopPresentation();
      else if (event.key === "ArrowRight" || event.key === " ")
        this.#navigatePresentation(presentation.index + 1);
      else if (event.key === "ArrowLeft") this.#navigatePresentation(presentation.index - 1);
      else if (event.key === "Home") this.#navigatePresentation(0);
      else if (event.key === "End") this.#navigatePresentation(slideDocument.cards.length - 1);
    };
    this.#presentation = presentation;
    void renderCard(presentationCard, slideDocument, presentation.index);
    presentation.onResize();
    window.addEventListener("resize", presentation.onResize);
    window.addEventListener("keydown", presentation.onKey);
    presentationCard.addEventListener("click", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      const button = target?.closest<HTMLElement>(".slide-obj-button");
      if (!button?.dataset.id) return;
      this.#callbacks.onPlayLink?.({
        id: button.dataset.id,
        layer: button.dataset.layer === "background" ? "background" : "card",
      });
    });
    overlay.addEventListener("click", (event) => {
      if (event.target === overlay) this.#stopPresentation();
    });
  }

  #stopPresentation(emit = true): void {
    const presentation = this.#presentation;
    if (!presentation) return;
    window.removeEventListener("resize", presentation.onResize);
    window.removeEventListener("keydown", presentation.onKey);
    presentation.overlay.remove();
    this.#presentation = null;
    if (emit) {
      this.#callbacks.onPlayNavigation?.({ card: presentation.index });
      this.#callbacks.onPlayStop?.({});
    }
  }

  async #exportPdf(slideDocument: SlideDocument): Promise<Uint8Array> {
    installPresentationCss();
    const holder = document.createElement("div");
    holder.className = "slide-present-overlay";
    holder.style.cssText =
      "position:absolute;left:-100000px;top:0;display:block;pointer-events:none;background:#fff;";
    document.body.append(holder);
    const pages: HTMLDivElement[] = [];
    try {
      for (let index = 0; index < slideDocument.cards.length; index++) {
        const page = document.createElement("div");
        page.className = "slide-card";
        holder.append(page);
        // Paint images are loaded asynchronously by the renderer; wait for
        // both layers before handing the connected page to html2canvas.
        await renderCard(page, slideDocument, index);
        pages.push(page);
      }
      return await pdfBytesFromElementPages(pages, { background: "#ffffff" });
    } finally {
      holder.remove();
    }
  }

  #currentCard(): SlideCard | undefined {
    return this.#document().cards[this.#state.card];
  }

  #click(event: MouseEvent): void {
    if (this.#state.mode !== "present") return;
    const target = event.target instanceof Element ? event.target : null;
    const button = target?.closest<HTMLElement>(".slide-obj-button");
    if (button?.dataset.id) {
      this.#callbacks.onPlayLink?.({
        id: button.dataset.id,
        layer: button.dataset.layer === "background" ? "background" : "card",
      });
    }
  }

  #keyDown(event: KeyboardEvent): void {
    if (this.#state.mode !== "present") return;
    if (event.key === "ArrowRight" || event.key === " ")
      this.#navigate(this.#state.card + 1, event);
    else if (event.key === "ArrowLeft") this.#navigate(this.#state.card - 1, event);
    else if (event.key === "Home") this.#navigate(0, event);
    else if (event.key === "End") this.#navigate(this.#document().cards.length - 1, event);
    else if (event.key === "Escape") {
      event.preventDefault();
      this.#callbacks.onPlayStop?.({});
    }
  }

  #navigate(card: number, event: KeyboardEvent): void {
    event.preventDefault();
    const next = Math.max(0, Math.min(card, this.#document().cards.length - 1));
    if (next !== this.#state.card) this.#callbacks.onPlayNavigation?.({ card: next });
  }
}
