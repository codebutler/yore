// What a program's widgets load from the web, held back until the program may
// use the network. A picture, a film or a page asks a computer for something
// just as `Http.fetch` does, and its address can carry anything there, so the
// answer is the same one (scripting/internal/program-network.ts).
//
// A widget belongs to the program that made it, or to the one it is put in.
// The kernel holds back what it sends to the renderer, whatever widget it is;
// what the widget says about itself is unchanged. The desktop's own widgets and
// those of a program nobody has to be asked about have no `WebAccess`.

import type { Dispose } from "../../std/signal.ts";
import { isWebAddress } from "../../platform/web-address.ts";
import type { NamedPaintStates, PaintState } from "../../platform/renderer/paint-contract.ts";
import type { ContentState, GlyphState, WebViewSandbox } from "../../platform/renderer/types.ts";
import { beginsHeld, heldPage, mentionsWebContent, withoutLinks } from "./web-page.ts";

/** Whether one program may use the network. Asked about when it first needs it. */
export class WebAccess {
  /** The answer: null until there is one. */
  #granted: boolean | null = null;
  #checking: Promise<void> | null = null;
  readonly #hearers = new Set<() => void>();
  readonly #ask: () => Promise<void>;
  #looking: (() => Promise<boolean>) | null;

  /** `ask` settles with the user's answer: a refusal rejects. `known` says
   *  whether it may without anybody being asked. */
  constructor(ask: () => Promise<void>, known: () => Promise<boolean>) {
    this.#ask = ask;
    this.#looking = known;
  }

  /** What was answered, or null while nothing was. */
  get granted(): boolean | null {
    return this.#granted;
  }

  /** Resolves when it may, asking when it has to; rejects when it may not. */
  check(): Promise<void> {
    if (this.#granted) return Promise.resolve();
    return (this.#checking ??= this.#ask()
      .then(
        () => {
          this.#answer(true);
        },
        (error: unknown) => {
          this.#answer(false);
          throw error;
        },
      )
      .finally(() => {
        this.#checking = null;
      }));
  }

  /** Finds out, once, whether it may without asking: for what is shown in
   *  another way meanwhile but is not worth a question. */
  look(): void {
    const known = this.#looking;
    this.#looking = null;
    void known?.().then(
      (may) => {
        if (may) this.#answer(true);
      },
      () => {},
    );
  }

  /** Whether it may now; when it may not yet, `then` runs once it does. */
  allows(then: () => void): boolean {
    if (this.#granted) return true;
    void this.check().then(then, () => {});
    return false;
  }

  /** Hears each answer that is another than the one before. */
  onAnswer(hear: () => void): Dispose {
    this.#hearers.add(hear);
    return () => {
      this.#hearers.delete(hear);
    };
  }

  #answer(granted: boolean): void {
    if (this.#granted === granted) return;
    this.#granted = granted;
    for (const hear of Array.from(this.#hearers)) hear();
  }
}

/** Finds whose program the code running now works for. */
export type WebAccessSource = () => WebAccess | null;

let current: WebAccessSource | null = null;

/** Runs `fn` for a program: the widgets it makes are that program's. */
export function withWebAccess<T>(source: WebAccessSource, fn: () => T): T {
  const was = current;
  current = source;
  try {
    return fn();
  } finally {
    current = was;
  }
}

/** The access of the program the code running now works for, or null where it
 *  is nobody's who has to be asked about. */
export function currentWebAccess(): WebAccess | null {
  return current?.() ?? null;
}

/** What is sent to the renderer in place of what was given (the same object
 *  when nothing is held), and whether something in it waits for the answer. */
interface Held<T> {
  readonly changes: Partial<T>;
  readonly waits: boolean;
}

/** The fields of a widget's content that a renderer loads something for. (A
 *  VectorCanvas and a rich text show only pictures that are in their text.) */
export const WEB_CONTENT = [
  "imageSource",
  "mediaSource",
  "webSource",
  "webDocument",
  "glyph",
] as const satisfies readonly (keyof ContentState)[];

/** The same of its paint. */
export const WEB_PAINT = [
  "maskImage",
  "cursor",
  "states",
] as const satisfies readonly (keyof PaintState)[];

/** A picture that shows nothing. */
const NO_PICTURE = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";

/** What a view shows in place of a page by its address, after a no. */
export const REFUSED_PAGE =
  '<body style="margin: 12px; font: 14px sans-serif; color: rgb(var(--c-fg))">' +
  "This page is not shown, because the program may not use the network.</body>";

/** A page as it is shown before the program may use the network. Its scripts
 *  could go anywhere, so a page that runs some waits for the answer, as one that
 *  names something on the web does; null: nothing to show meanwhile. */
export function pageBeforeAccess(
  access: WebAccess,
  html: string,
  sandbox: WebViewSandbox | undefined,
): { readonly html: string | null; readonly waits: boolean } {
  // The desktop hears of a link in a page that has its own origin or a script
  // of the desktop's in it; in any other the link would be followed.
  const heard = !sandbox || sandbox.scripts === true || sandbox.sameOrigin === true;
  const held = heard ? heldPage(html) : withoutLinks(heldPage(html));
  // What a view holds back itself (`WebView.pictureBar`) is not asked about.
  if (beginsHeld(html)) return { html: held, waits: false };
  const runsScripts = sandbox === undefined || sandbox.scripts === true;
  const waits = runsScripts || mentionsWebContent(html);
  return { html: waits && access.granted === null ? null : held, waits };
}

function heldGlyph(glyph: GlyphState): GlyphState {
  const { spec } = glyph;
  if (!spec || typeof spec === "string") return glyph;
  const { img, avatarImg, fileImg, ...rest } = spec;
  if (![img, avatarImg, fileImg].some((address) => address && isWebAddress(address))) return glyph;
  return { ...glyph, spec: rest };
}

/** Changes of a widget's content (`whole`: all of it, with them) before the
 *  program may use the network. */
export function heldContent(
  access: WebAccess,
  whole: ContentState,
  changes: Partial<ContentState>,
): Held<ContentState> {
  let held: Partial<ContentState> | null = null;
  let waits = false;
  const hold = (instead: Partial<ContentState>): void => {
    held = { ...(held ?? changes), ...instead };
    waits = true;
  };
  if (changes.imageSource && isWebAddress(changes.imageSource)) hold({ imageSource: undefined });
  if (changes.mediaSource && isWebAddress(changes.mediaSource)) hold({ mediaSource: undefined });
  // A page by its address waits wherever it is, also one that is all in its
  // address or comes with Yore: what it does there cannot be held back.
  if (changes.webSource !== undefined)
    hold({
      webSource: undefined,
      ...(access.granted === false ? { webDocument: REFUSED_PAGE, webDesktopChrome: true } : {}),
    });
  if (changes.glyph) {
    const glyph = heldGlyph(changes.glyph);
    if (glyph !== changes.glyph) hold({ glyph });
  }
  // What a page may do decides how it is held, so another sandbox is another page.
  const html = changes.webDocument ?? ("webSandbox" in changes ? whole.webDocument : undefined);
  if (html !== undefined) {
    const page = pageBeforeAccess(access, html, whole.webSandbox);
    held = { ...(held ?? changes), webDocument: page.html ?? undefined, webHeld: true };
    waits ||= page.waits;
  }
  return { changes: held ?? changes, waits };
}

type Cursor = PaintState["cursor"];

function heldCursor(cursor: Cursor): Cursor {
  return typeof cursor === "object" && isWebAddress(cursor.image) ? cursor.fallback : cursor;
}

function heldStates(states: NamedPaintStates): NamedPaintStates {
  let held: NamedPaintStates | null = null;
  for (const name of Object.keys(states) as (keyof NamedPaintStates)[]) {
    const look = states[name];
    if (!look?.cursor) continue;
    const cursor = heldCursor(look.cursor);
    if (cursor !== look.cursor) held = { ...(held ?? states), [name]: { ...look, cursor } };
  }
  return held ?? states;
}

/** Changes of a widget's paint before the program may use the network. A
 *  widget whose mask is held shows nothing: whole, it would be another picture. */
export function heldPaint(changes: Partial<PaintState>): Held<PaintState> {
  let held: Partial<PaintState> | null = null;
  const hold = (instead: Partial<PaintState>): void => {
    held = { ...(held ?? changes), ...instead };
  };
  if (changes.maskImage && isWebAddress(changes.maskImage)) hold({ maskImage: NO_PICTURE });
  if (changes.cursor) {
    const cursor = heldCursor(changes.cursor);
    if (cursor !== changes.cursor) hold({ cursor });
  }
  if (changes.states) {
    const states = heldStates(changes.states);
    if (states !== changes.states) hold({ states });
  }
  return { changes: held ?? changes, waits: held !== null };
}
