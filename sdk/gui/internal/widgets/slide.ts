// Semantic Slide player: in-window Play, the Present surface and printing
// over a value-shaped document. Every card is composed from the same
// `SlideObjectView`s the designer shows, over its paint layers as pictures,
// so the player is ordinary toolkit widgets on every renderer (renderer-
// boundary audit A2). Transitions are the toolkit's motion (`enter`).

import type { PrintOptions } from "../../../platform/renderer/types.ts";
import type {
  SlideCard,
  SlideDocument,
  SlideLayer,
  SlideMode,
  SlideObject,
  SlidePlayLink,
  SlidePlayNavigation,
} from "../slide-document.ts";
import { Box } from "./box.ts";
import { Image } from "./image.ts";
import { PrintHost } from "./print-host.ts";
import { SlideObjectView } from "./slide-object-view.ts";
import { Surface } from "./surface.ts";
import {
  foregroundColor,
  inputColor,
  percent,
  rgbColor,
  Widget,
  type KeyStrokeSample,
  type MotionFrame,
} from "./widget.ts";
import { itemAt } from "../../../std/array.ts";
import { Listeners } from "../listeners.ts";

export type {
  SlideBackground,
  SlideCard,
  SlideDocument,
  SlideLayer,
  SlideMode,
  SlideObject,
  SlidePaintTool,
  SlidePlayLink,
  SlidePlayNavigation,
  SlideTextEdit,
  SlideTextRun,
} from "../slide-document.ts";

const EMPTY_DOCUMENT: SlideDocument = {
  version: 1,
  width: 640,
  height: 400,
  backgrounds: [],
  cards: [],
};

/** How long a card takes to come in, ms. */
const TRANSITION_MS = 320;
/** How much of the screen a presented card fills. */
const PRESENT_FILL = 0.95;

function copyObject(object: SlideObject): SlideObject {
  return object.kind === "text" && object.runs
    ? { ...object, runs: object.runs.map((run) => ({ ...run })) }
    : { ...object };
}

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

/** The pose a card comes in from, by its transition. */
function transitionFrame(transition: string | undefined): MotionFrame | null {
  if (transition === "dissolve") return { opacity: 0 };
  if (transition === "wipe") return { translateX: percent(-100) };
  if (transition === "iris") return { scale: 0, opacity: 0 };
  return null;
}

function clampCard(document: SlideDocument, card: number): number {
  const last = Math.max(0, document.cards.length - 1);
  return Math.max(0, Math.min(Number.isFinite(card) ? Math.floor(card) : 0, last));
}

/** A key that moves a playing stack, as the card it moves to (null: none). */
function navigationKey(key: string, card: number, count: number): number | null {
  if (key === "ArrowRight" || key === " ") return Math.min(card + 1, count - 1);
  if (key === "ArrowLeft") return Math.max(card - 1, 0);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

interface Presentation {
  readonly surface: Surface;
  readonly card: Box;
  readonly document: SlideDocument;
  index: number;
  readonly unregister: () => void;
}

/**
 * A card stack's player: shows a `SlideDocument`'s cards, plays it in the
 * window (`mode("present")`: buttons follow their links and
 * `onPlayLink`/`onPlayNavigation` report them), presents it full screen and
 * prints it. Authoring a stack is Slide's own designer, not this player.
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
  #document: SlideDocument;
  #card = 0;
  #mode: SlideMode = "author";
  /** What the card shows now: the document and card it was built for. */
  #shown: { document: SlideDocument; card: number } | null = null;
  /** The card and mode the last render showed: a card change while playing
   *  is a transition, whatever document object the program passed. */
  #shownCard = -1;
  #shownMode: SlideMode | null = null;
  readonly #frame: Box;
  readonly #face: Box;
  readonly #printHost = new PrintHost();
  #presentation: Presentation | null = null;
  readonly #links = new Listeners<(link: SlidePlayLink) => void>();
  readonly #navigations = new Listeners<(navigation: SlidePlayNavigation) => void>();
  readonly #stops = new Listeners<() => void>();

  /** A player showing `document` (an empty 640×400 stack when none). */
  constructor(document: SlideDocument = EMPTY_DOCUMENT) {
    super("box");
    this.#document = copyDocument(document);
    this.#face = new Box().relative().clip().focusStop();
    // The frame clips the card, so a wipe comes in within it.
    this.#frame = new Box().relative().flexNone().clip().child(this.#face);
    this.grow()
      .flexCol()
      .minW(0)
      .minH(0)
      .relative()
      .items("center")
      .justify("center")
      .overflow("auto")
      .children([this.#frame, this.#printHost]);
    this.#face.onKeyStroke((sample) => this.#key(sample));
    this.#render();
  }

  /** Takes a presentation down with the player. */
  override dispose(): void {
    this.#stopPresentation(false);
    super.dispose();
  }

  /**
   * Shows a stack: its size, backgrounds and cards.
   */
  document(document: SlideDocument): this {
    this.#document = copyDocument(document);
    this.#card = clampCard(this.#document, this.#card);
    return this.#render();
  }

  /** The stack it shows. */
  getDocument(): SlideDocument {
    return copyDocument(this.#document);
  }

  /** Shows a card (0 is the first; kept within the stack). */
  activeCard(card: number): this {
    this.#card = clampCard(this.#document, card);
    return this.#render();
  }

  /** The card it shows (0 is the first). */
  getActiveCard(): number {
    return this.#card;
  }

  /**
   * `"present"` plays the stack in the window (buttons follow their links);
   * `"author"` shows the card still.
   *
   * @wren-design
   */
  mode(mode: SlideMode): this {
    const entering = mode === "present" && this.#mode !== "present";
    this.#mode = mode;
    this.#render();
    if (entering) this.#focusFace();
    return this;
  }

  /** Whether it plays the stack or shows a card still. */
  getMode(): SlideMode {
    return this.#mode;
  }

  override focus(): this {
    this.#focusFace();
    return this;
  }

  /** Focus the card (where Play's keys go), once it is on screen. */
  #focusFace(): void {
    this.afterMount(() => {
      this.flush();
      if (this.#face.lifecycle === "mounted") this.#face.focus();
    });
  }

  /** Presents a stack full screen, from a card (0 is the first): the arrow
   *  keys, Space, Home and End move through it, a linked button follows its
   *  link (`onPlayLink`), and Escape or a press outside the card ends it
   *  (`onPlayStop`). */
  startPresentation(document: SlideDocument, card = 0): this {
    this.#stopPresentation(false);
    if (!document.cards.length) return this;
    const copy = copyDocument(document);
    const index = clampCard(copy, card);
    // The card (what moves in a transition) inside a clipped, scaled frame.
    const stage = new Box().relative().w(copy.width).h(copy.height);
    const face = new Box()
      .relative()
      .clip()
      .flexNone()
      .w(copy.width)
      .h(copy.height)
      .background(inputColor())
      .transformOrigin("center", "center")
      .child(stage);
    const surface = new Surface({ layer: "presentation" })
      .fixed()
      .inset(0)
      .background(rgbColor(0, 0, 0))
      .flexCol()
      .items("center")
      .justify("center")
      .cursor("default")
      .child(face);
    surface.onClick((press) => {
      if (press.id === surface.id) this.#stopPresentation();
    });
    surface.onResize((sample) => {
      if (sample.id !== surface.id) return;
      face.scale(Math.min(sample.width / copy.width, sample.height / copy.height) * PRESENT_FILL);
    });
    const environment = this.requireEnvironment();
    surface.open(environment);
    const presentation: Presentation = {
      surface,
      card: stage,
      document: copy,
      index,
      unregister: environment.services.keyboard.push("slide-present", (event) => {
        if (event.kind !== "down" || this.#presentation !== presentation) return;
        if (event.key === "Escape") {
          this.#stopPresentation();
          return true;
        }
        const next = navigationKey(event.key, presentation.index, copy.cards.length);
        if (next === null) return;
        this.navigatePresentation(next);
        return true;
      }),
    };
    this.#presentation = presentation;
    this.#fill(stage, copy, index);
    return this;
  }

  /** Moves the presentation to a card (0 is the first). */
  navigatePresentation(card: number): this {
    const presentation = this.#presentation;
    if (!presentation) return this;
    const next = clampCard(presentation.document, card);
    if (next === presentation.index) return this;
    presentation.index = next;
    this.#fill(presentation.card, presentation.document, next);
    this.#transition(presentation.card, presentation.document.cards[next]);
    for (const report of this.#navigations.values()) report({ card: next });
    return this;
  }

  /** Ends the presentation. */
  stopPresentation(): this {
    this.#stopPresentation(false);
    return this;
  }

  /**
   * Prints a stack, one card to a page (landscape when its cards are wider
   * than tall), from the program's window. A stack with no cards prints
   * nothing.
   */
  printCards(document: SlideDocument, options: PrintOptions = {}): this {
    if (!document.cards.length) return this;
    const copy = copyDocument(document);
    const pages = new Box().children(
      copy.cards.map((_, index) => {
        const page = new Box().relative().clip().w(copy.width).h(copy.height);
        if (index) page.pageBreakBefore();
        this.#fill(page, copy, index);
        return page;
      }),
    );
    this.#printHost.printContent(pages, {
      orientation: copy.width > copy.height ? "landscape" : "portrait",
      ...options,
    });
    return this;
  }

  /**
   * A button with a link was pressed while the stack plays or presents:
   * which object (its id and layer). The program decides where it goes.
   *
   * @wren-design
   */
  onPlayLink(handler: (link: SlidePlayLink) => void): this {
    this.#links.add(handler);
    return this;
  }

  /**
   * The presentation moved to another card (the arrow keys, Space, Home or End).
   *
   * @wren-design
   */
  onPlayNavigation(handler: (navigation: SlidePlayNavigation) => void): this {
    this.#navigations.add(handler);
    return this;
  }

  /**
   * The presentation or play asked to end (Escape).
   *
   * @wren-design
   */
  onPlayStop(handler: () => void): this {
    this.#stops.add(handler);
    return this;
  }

  #render(): this {
    const playing = this.#mode === "present";
    const document = this.#document;
    this.p(playing ? 0 : 20).background(playing ? rgbColor(0, 0, 0) : foregroundColor(0.06));
    if (playing) this.#frame.noBorder();
    else this.#frame.border(foregroundColor(0.3));
    this.#frame
      .shadows(
        playing
          ? []
          : [
              {
                color: rgbColor(0, 0, 0, 0.2),
                offsetX: 0,
                offsetY: 4,
                blur: 12,
                spread: 0,
                inset: false,
              },
            ],
      )
      .background(inputColor());
    this.#face.w(document.width).h(document.height);
    const enters = playing && this.#shownMode === "present" && this.#shownCard !== this.#card;
    this.#shownCard = this.#card;
    this.#shownMode = this.#mode;
    const shown = this.#shown;
    if (shown?.document === document && shown.card === this.#card) return this;
    this.#shown = { document, card: this.#card };
    this.#fill(this.#face, document, this.#card);
    if (enters) this.#transition(this.#face, document.cards[this.#card]);
    return this;
  }

  /** Puts a card's layers in `target`: the background's paint and objects,
   *  then the card's. */
  #fill(target: Box, document: SlideDocument, index: number): void {
    const card = itemAt(document.cards, index);
    const leaving = [...target.childNodes];
    const dispose = () => {
      for (const old of leaving) if (old.parent !== target) old.dispose();
    };
    if (!card) {
      target.replaceChildren([]);
      dispose();
      return;
    }
    const background = document.backgrounds.find((candidate) => candidate.id === card.backgroundId);
    const layer = (
      which: SlideLayer,
      paint: string | undefined,
      objects: readonly SlideObject[],
    ) => [
      ...(paint ? [new Image(paint).fit("fill").pixelated().absolute().left(0).top(0).fill()] : []),
      ...objects.map((object) =>
        new SlideObjectView(object)
          .absolute()
          .left(object.x)
          .top(object.y)
          .w(object.width)
          .h(object.height)
          .onPress(() => {
            this.#press(object.id, which);
          }),
      ),
    ];
    target.replaceChildren([
      ...layer("background", background?.paint, background?.objects ?? []),
      ...layer("card", card.paint, card.objects),
    ]);
    dispose();
  }

  #transition(target: Box, card: SlideCard | undefined): void {
    const frame = transitionFrame(card?.transition);
    if (frame) target.enter(frame, TRANSITION_MS);
  }

  #press(id: string, layer: SlideLayer): void {
    if (this.#mode !== "present" && !this.#presentation) return;
    for (const report of this.#links.values()) report({ id, layer });
  }

  #key(sample: KeyStrokeSample) {
    if (sample.kind !== "down" || this.#mode !== "present") return;
    if (sample.key === "Escape") {
      for (const stop of this.#stops.values()) stop();
      return { type: "consume" } as const;
    }
    const next = navigationKey(sample.key, this.#card, this.#document.cards.length);
    if (next === null) return;
    if (next !== this.#card)
      for (const report of this.#navigations.values()) report({ card: next });
    return { type: "consume" } as const;
  }

  #stopPresentation(report = true): void {
    const presentation = this.#presentation;
    if (!presentation) return;
    this.#presentation = null;
    presentation.unregister();
    presentation.surface.close();
    if (!report) return;
    for (const navigation of this.#navigations.values()) navigation({ card: presentation.index });
    for (const stop of this.#stops.values()) stop();
  }
}
