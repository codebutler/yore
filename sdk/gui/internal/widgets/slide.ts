// Semantic Slide player widget: in-window Play, the Present overlay and PDF
// export over a value-shaped document. Authoring is the DesignSurface
// composition (SlideObjectView + SlidePaintLayer); no DOM node, selector or
// browser object crosses the toolkit boundary here either.

import type {
  RenderResult,
  SlideAction,
  SlideDocument,
  SlideMode,
  SlidePlayLink,
  SlidePlayNavigation,
  SlideResult,
  SlideState,
} from "../../../platform/renderer/types.ts";
import { Widget } from "./widget.ts";

export type {
  SlideAction,
  SlideBackground,
  SlideCard,
  SlideDocument,
  SlideLayer,
  SlideMode,
  SlideObject,
  SlidePaintChange,
  SlidePaintTool,
  SlidePlayLink,
  SlidePlayNavigation,
  SlidePlayStop,
  SlideResult,
  SlideState,
  SlideTextEdit,
  SlideTextRun,
} from "../../../platform/renderer/types.ts";

const EMPTY_DOCUMENT: SlideDocument = {
  version: 1,
  width: 640,
  height: 400,
  backgrounds: [],
  cards: [],
};

function copyDocument(document: SlideDocument): SlideDocument {
  return {
    version: document.version,
    width: document.width,
    height: document.height,
    backgrounds: document.backgrounds.map((background) => ({
      ...background,
      objects: background.objects.map(copyObject),
    })),
    cards: document.cards.map((card) => ({
      ...card,
      objects: card.objects.map(copyObject),
    })),
  };
}

function copyObject<T extends SlideState["document"]["cards"][number]["objects"][number]>(
  object: T,
): T {
  return {
    ...object,
    ...("runs" in object && object.runs ? { runs: object.runs.map((run) => ({ ...run })) } : {}),
  } as T;
}

/**
 * A card stack's player: shows a `SlideDocument`'s cards, plays it in the
 * window (`mode("present")`: buttons follow their links and
 * `onPlayLink`/`onPlayNavigation` report them), presents it full screen and
 * exports it as a PDF. Authoring a stack is Slide's own designer, not this
 * player.
 *
 * @example
 * ```wren
 * import "gui/content" for Slide
 * var deck = Slide.new({
 *   "version": 1, "width": 320, "height": 200,
 *   "backgrounds": [{"id": "bg", "objects": []}],
 *   "cards": [{"id": "c1", "backgroundId": "bg", "transition": "none", "objects": [
 *     {"kind": "text", "id": "t", "x": 20, "y": 20, "width": 280, "height": 40, "text": "Hello"}
 *   ]}]
 * })
 * deck.mode = "present"
 * System.print(deck.activeCard) //> 0
 * ```
 *
 * @example
 * ```ts
 * import { Slide } from "../../sdk/gui/toolkit.ts";
 * const deck = new Slide().mode("present");
 * deck.onPlayNavigation((navigation) => console.log(navigation.card));
 * ```
 *
 * @wren-control icon=presentation size=320x200 min=80x50 event=PlayLink
 * @wren-category Content
 */
export class Slide extends Widget {
  #state: SlideState;

  /** A player showing `document` (an empty 640×400 stack when none). */
  constructor(document: SlideDocument = EMPTY_DOCUMENT) {
    super("slide");
    this.#state = { document: copyDocument(document), card: 0, mode: "author" };
    this.content({ slide: this.#state });
    this.grow().flexCol().minW(0).minH(0);
  }

  #setState(changes: Partial<SlideState>): this {
    this.#state = { ...this.#state, ...changes };
    return this.content({ slide: this.#state });
  }

  #command(action: SlideAction): RenderResult | undefined {
    if (this.lifecycle !== "mounted") return;
    return this.invokeRenderer({ type: "slide", id: this.id, action });
  }

  #result(action: SlideAction): SlideResult {
    const response = this.invokeRendererResult({ type: "slide", id: this.id, action });
    if (response.type !== "slide") throw new Error("renderer returned no slide result");
    return response.result;
  }

  /**
   * Shows a stack: its size, backgrounds and cards.
   */
  document(document: SlideDocument): this {
    const next = copyDocument(document);
    return this.#setState({
      document: next,
      card: Math.max(0, Math.min(this.#state.card, next.cards.length - 1)),
    });
  }

  /** The stack it shows. */
  getDocument(): SlideDocument {
    return copyDocument(this.#state.document);
  }

  /** Shows a card (0 is the first; kept within the stack). */
  activeCard(card: number): this {
    const last = Math.max(0, this.#state.document.cards.length - 1);
    const next = Number.isFinite(card) ? Math.floor(card) : 0;
    return this.#setState({ card: Math.max(0, Math.min(next, last)) });
  }

  /** The card it shows (0 is the first). */
  getActiveCard(): number {
    return this.#state.card;
  }

  /**
   * `"present"` plays the stack in the window (buttons follow their links);
   * `"author"` shows the card still.
   *
   * @wren-design
   */
  mode(mode: SlideMode): this {
    return this.#setState({ mode });
  }

  /** Whether it plays the stack or shows a card still. */
  getMode(): SlideMode {
    return this.#state.mode;
  }

  override focus(): this {
    this.#command({ type: "focus" });
    return this;
  }

  /** Presents a stack full screen, from a card (0 is the first): arrows and
   *  clicks move through it, and Escape ends it (`onPlayStop`). */
  startPresentation(document: SlideDocument, card = 0): this {
    this.#command({ type: "start-presentation", document: copyDocument(document), card });
    return this;
  }

  /** Moves the presentation to a card (0 is the first). */
  navigatePresentation(card: number): this {
    this.#command({ type: "navigate-presentation", card });
    return this;
  }

  /** Ends the presentation. */
  stopPresentation(): this {
    this.#command({ type: "stop-presentation" });
    return this;
  }

  /** A stack as a PDF file's bytes, one page per card. */
  exportPdf(document: SlideDocument): Promise<Uint8Array> {
    const result = this.#result({ type: "export-pdf", document: copyDocument(document) });
    if (result.type !== "bytes-task") throw new Error("renderer returned no Slide PDF task");
    return result.value;
  }

  /**
   * A button with a link was pressed while the stack plays or presents:
   * which object (its id and layer). The program decides where it goes.
   *
   * @wren-design
   */
  onPlayLink(handler: (link: SlidePlayLink) => void): this {
    return this.onSlidePlayLinkEvent((event) => handler(event.link));
  }

  /**
   * The presentation moved to another card (arrows or a click).
   *
   * @wren-design
   */
  onPlayNavigation(handler: (navigation: SlidePlayNavigation) => void): this {
    return this.onSlidePlayNavigationEvent((event) => handler(event.navigation));
  }

  /**
   * The presentation or play asked to end (Escape).
   *
   * @wren-design
   */
  onPlayStop(handler: () => void): this {
    return this.onSlidePlayStopEvent(() => handler());
  }
}
