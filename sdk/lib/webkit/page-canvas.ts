// A web page on a Canvas: its pictures, the pointer, keys and text the user
// gives it, and what it asks the user. session.ts (a browser's page) and
// web-content.ts (a WebView's) both show theirs with it. The engine is
// sdk/platform/native/linux/webkit/engine.ts, which the host starts.
//
// localStorage["yore.webkit.pageDebug"]="1" traces what pages report as
// `[webkit]`.
import type { Canvas, EditOperation, KeyStrokeSample, Window } from "../../gui/toolkit.ts";
import {
  onCanvasWorkerFrameDue,
  setCanvasTextInputArea,
  transferCanvasToWorker,
} from "../../gui/canvas-surface.ts";
import { mountedEnvironmentOf } from "../../gui/environment.ts";
import { displayScale } from "../../gui/internal/display-scale.ts";
import { availableShortcuts, chordMatches, parseChord } from "../../gui/shortcuts.ts";
import { readLocalStorage } from "../../platform/storage.ts";
import type {
  WebEdit,
  WebEngine,
  WebPage,
  WebPageEvent,
  WebQuestion,
  WebSize,
} from "../../platform/native/linux/webkit/engine.ts";
import { createGeckoImeBridge } from "../gecko/internal/ime-input.ts";
import type { Patience, WebReply } from "./questions.ts";

/** What a host has for pages to be shown with. */
export interface WebHost {
  /** The engine, started by the first page that needs it. Rejects, saying
   *  why, where pages cannot be shown. */
  engine(): Promise<WebEngine>;
  /** A page is sent somewhere now, by the program at work. */
  opened(): void;
  /** `MadePictures.claim`: a Canvas that shows pictures made elsewhere. */
  claim(take: () => number | null, handOver: () => void): () => void;
}

export interface PageCanvas {
  /** Shows `page` in place of the one before, which is closed. `heard` gets
   *  what is not about showing it; `asks`: the user answers its questions
   *  (else each is refused). */
  open(page: WebPage, options: { readonly asks: boolean; heard(event: WebPageEvent): void }): void;
  /** The user sent the page somewhere: its questions are heard again. */
  sent(): void;
  /** The page is looked at, or no more. */
  show(shown: boolean): void;
  dispose(): void;
}

/** The toolkit's cursor for a CSS cursor's name. */
type CanvasCursor = Parameters<Canvas["cursor"]>[0];
const CURSORS: Readonly<Record<string, CanvasCursor>> = {
  pointer: "pointer",
  text: "text",
  "vertical-text": "text",
  crosshair: "crosshair",
  cell: "cell",
  copy: "copy",
  alias: "copy",
  move: "move",
  "all-scroll": "move",
  grab: "grab",
  grabbing: "grabbing",
  "not-allowed": "not-allowed",
  "no-drop": "not-allowed",
  none: "none",
  "zoom-in": "zoom-in",
  "zoom-out": "zoom-out",
  "col-resize": "col-resize",
  "row-resize": "row-resize",
  "e-resize": "ew-resize",
  "w-resize": "ew-resize",
  "ew-resize": "ew-resize",
  "n-resize": "ns-resize",
  "s-resize": "ns-resize",
  "ns-resize": "ns-resize",
  "ne-resize": "nesw-resize",
  "sw-resize": "nesw-resize",
  "nesw-resize": "nesw-resize",
  "nw-resize": "nwse-resize",
  "se-resize": "nwse-resize",
  "nwse-resize": "nwse-resize",
};

const EDITS: Readonly<Record<Exclude<EditOperation, "paste">, WebEdit>> = {
  undo: "Undo",
  redo: "Redo",
  cut: "Cut",
  copy: "Copy",
  "select-all": "SelectAll",
};

/** Pixels one line of a wheel is. */
const LINE = 40;

export function webkitDebug(...values: unknown[]): void {
  if (readLocalStorage("yore.webkit.pageDebug") === "1") console.log("[webkit]", ...values);
}

/** The size and density of a page that fills `canvas`. */
export function pageSize(canvas: Canvas): WebSize {
  const box = canvas.measureLayout();
  return {
    width: Math.max(1, Math.round(box.width)),
    height: Math.max(1, Math.round(box.height)),
    scale: displayScale(canvas),
  };
}

/** Whether the window around the page has a command on this key: a browser's
 *  own chords (a new tab, the address) work while its page has the keys. */
export function windowTakes(win: Pick<Window, "commands"> | null, key: KeyStrokeSample): boolean {
  if (!win || !(key.ctrl || key.meta || key.alt || /^F\d+$/.test(key.key))) return false;
  return win.commands().some((command) =>
    availableShortcuts(command.getShortcuts()).some((chord) => {
      const parsed = parseChord(chord);
      return parsed.shift === key.shift && chordMatches(parsed, key);
    }),
  );
}

/** `canvas` as the place of a web page, until disposed. */
export function pageCanvas(host: WebHost, canvas: Canvas, owner: () => Window | null): PageCanvas {
  const cleanups: (() => void)[] = [];
  let page: WebPage | null = null;
  /** Aborts when the page on it goes. */
  let over = new AbortController();
  let visible = true;
  let focused = false;
  /** Where the page is. */
  let address = "";
  let patience: Patience | null = null;
  const announce = host.claim(
    () => page?.picture() ?? null,
    () => {
      const { width, height } = pageSize(canvas);
      transferCanvasToWorker(canvas, width, height);
    },
  );
  onCanvasWorkerFrameDue(canvas, () => {
    page?.pictureShown();
  });

  async function ask(
    from: WebPage,
    about: WebQuestion,
    question: number,
    asks: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    // One nobody asks the user about does not hold them where they are.
    const no = about.type === "menu" ? -1 : about.type === "leave";
    try {
      const questions = await import("./questions.ts");
      const by = { canvas, owner: owner(), signal, address };
      const answer = () => questions.answerQuestion(about, by);
      let reply: WebReply | null = null;
      if (asks) {
        // These come of what the user just did.
        const users = about.type === "menu" || about.type === "files";
        patience ??= questions.createPatience();
        reply = users
          ? await answer()
          : await patience.ask(address, answer, () => questions.mayGoOn(by));
      }
      const [yes, ...values] = reply ?? [no];
      from.answer(question, yes, ...values);
    } catch (error) {
      console.error("[webkit] a page's question was not asked:", error);
      from.answer(question, no);
    }
  }

  function open(next: WebPage, options: Parameters<PageCanvas["open"]>[1]): void {
    leave();
    page = next;
    const questions = new Map<number, AbortController>();
    const { signal } = over;
    next.resize(size);
    next.show(visible);
    if (focused) next.focus(true);
    next.listen((event) => {
      if (signal.aborted) return;
      if (event.type !== "picture" && event.type !== "progress") webkitDebug(event);
      switch (event.type) {
        case "picture":
          announce();
          break;
        case "location":
          ({ address } = event);
          break;
        case "cursor":
          canvas.cursor(CURSORS[event.name] ?? "default");
          break;
        case "text-input": {
          const { x, y, width, height } = event.caret;
          setCanvasTextInputArea(canvas, {
            editable: event.active,
            composing: ime.isComposing(),
            caret: height ? { left: x, top: y, width, height } : null,
          });
          break;
        }
        case "asked": {
          const answered = new AbortController();
          questions.set(event.question, answered);
          const either = AbortSignal.any([signal, answered.signal]);
          void ask(next, event.about, event.question, options.asks, either).finally(() => {
            questions.delete(event.question);
          });
          break;
        }
        case "asked-over":
          questions.get(event.question)?.abort();
          break;
        default:
      }
      options.heard(event);
    });
  }

  /** Closes the page on it. */
  function leave(): void {
    if (!page) return;
    over.abort();
    over = new AbortController();
    page.close();
    page = null;
    held.clear();
    down.clear();
    setCanvasTextInputArea(canvas, null);
    canvas.cursor("default");
  }

  // What the user types without keys, or composes.
  const ime = createGeckoImeBridge({
    start() {},
    update(text, how) {
      const caret = how?.caret ?? text.length;
      page?.preedit(text, Array.from(text.slice(0, caret)).length);
    },
    commit(text) {
      page?.commit(text);
    },
    cancel() {
      page?.preedit("", 0);
    },
  });
  canvas.onTextInput((input) => {
    if (page) ime.onTextInput(input);
  });

  const down = new Map<string, KeyStrokeSample>();
  canvas.onKeyStroke((key) => {
    if (!page) return;
    ime.noteKey(key);
    if (key.kind === "down") {
      if (windowTakes(owner(), key)) return;
      if (key.composing || key.key === "Process" || key.key === "Dead")
        return { type: "consume" as const };
      down.set(key.code, key);
    } else if (!down.delete(key.code)) return;
    page.key(key.kind === "down", key.key, key.code, key);
    // Meta is the desktop's.
    return key.meta ? undefined : { type: "consume" as const };
  });
  canvas.editOperations(["undo", "redo", "cut", "copy", "paste", "select-all"]);
  canvas.onEditCommand((operation) => {
    if (!page) return;
    if (operation !== "paste") {
      page.edit(EDITS[operation]);
      return;
    }
    void pasteInto(page);
  });

  const held = new Set<number>();
  const place = (sample: { clientX: number; clientY: number }) => {
    const box = canvas.measure();
    return [sample.clientX - box.left, sample.clientY - box.top] as const;
  };
  canvas.onPointer((sample) => {
    if (!page) return;
    const [x, y] = place(sample);
    const button = sample.button + 1;
    switch (sample.phase) {
      case "down":
        canvas.focus();
        canvas.capturePointer(sample.pointerId);
        held.add(button);
        page.pointer("down", x, y, button, [...held], sample.modifiers);
        return;
      case "up":
        if (!held.delete(button)) return;
        page.pointer("up", x, y, button, [...held], sample.modifiers);
        return;
      case "cancel":
        for (const each of Array.from(held)) {
          held.delete(each);
          page.pointer("up", x, y, each, [...held], sample.modifiers);
        }
        return;
      case "move":
      case "enter":
      case "leave":
        page.pointer(sample.phase, x, y, 0, [...held], sample.modifiers);
    }
  });
  canvas.onWheel((sample) => {
    if (!page) return;
    const [x, y] = place(sample);
    const unit =
      sample.unit === "line" ? LINE : sample.unit === "page" ? canvas.measureLayout().height : 1;
    page.scroll(x, y, sample.deltaX * unit, sample.deltaY * unit, sample.unit === "pixel", {
      ctrl: false,
      shift: false,
      alt: false,
      meta: false,
    });
    return { type: "prevent-default" };
  });
  // The page says when its menu opens, and on what.
  canvas.onRightClick(() => ({ type: "prevent-default" }));

  canvas.onFocusChange((on) => {
    focused = on;
    if (!on) {
      ime.onBlur();
      const keys = Array.from(down);
      down.clear();
      if (page) for (const [code, key] of keys) page.key(false, key.key, code, key);
    }
    page?.focus(on);
  });

  let size = pageSize(canvas);
  const resize = () => {
    const next = pageSize(canvas);
    if (next.width === size.width && next.height === size.height && next.scale === size.scale)
      return;
    size = next;
    page?.resize(next);
  };
  canvas.onResize((sample) => {
    if (sample.id === canvas.id) resize();
  });
  const environment = mountedEnvironmentOf(canvas);
  if (environment) cleanups.push(environment.services.geometry.subscribe(resize));

  return {
    open,
    sent() {
      patience?.reset();
    },
    show(shown) {
      visible = shown;
      page?.show(shown);
    },
    dispose() {
      leave();
      for (const cleanup of cleanups.splice(0)) cleanup();
    },
  };
}

/** Pastes the clipboard's text where the page's caret is. */
export async function pasteInto(page: WebPage): Promise<void> {
  const { readSystemClipboard } = await import("../../system/clipboard.ts");
  const text = await readSystemClipboard();
  if (text) page.paste(text);
}
