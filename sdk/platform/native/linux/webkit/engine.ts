// WPE WebKit in this process (web.c, libyore-web.so), as pages and values:
// the only code that knows its numbers. WebKit runs on a thread of its own;
// what it says arrives on this one when it wakes us.
// @ts-expect-error -- bun:ffi is provided only by the native runtime.
import * as runtimeFFI from "bun:ffi";
import { keycodeOf, keysymOf } from "./keys.ts";

const symbols = {
  yore_web_start: { args: ["ptr", "buffer", "buffer", "u32"], returns: "ptr" },
  yore_web_send: { args: ["u32", "u32", "buffer", "buffer", "u32"], returns: "void" },
  yore_web_next: { args: ["buffer", "buffer", "u32"], returns: "i32" },
  yore_web_frame: { args: ["u32", "buffer"], returns: "u32" },
  yore_web_frame_shown: { args: ["u32"], returns: "void" },
  yore_web_frame_done: { args: ["u32"], returns: "void" },
  yore_web_end: { args: [], returns: "void" },
} as const;

const graphicsSymbols = {
  ys_shared_formats: { args: ["buffer", "i32", "buffer", "i32"], returns: "i32" },
  ys_shared_image: {
    args: ["i32", "i32", "u32", "u32", "u32", "buffer", "i32", "i32"],
    returns: "u32",
  },
  ys_shared_pixels: { args: ["u32", "i32", "i32", "i32", "ptr", "buffer", "i32"], returns: "u32" },
  ys_shared_drop: { args: ["u32"], returns: "i32" },
  ys_error: { args: [], returns: "cstring" },
} as const;

type Pointer = number;
interface Calls {
  yore_web_start(
    wake: Pointer,
    text: Uint8Array,
    formats: Uint32Array,
    count: number,
  ): Pointer | null;
  yore_web_send(
    kind: number,
    page: number,
    numbers: Float64Array,
    text: Uint8Array,
    length: number,
  ): void;
  yore_web_next(values: Float64Array, text: Uint8Array, capacity: number): number;
  yore_web_frame(page: number, out: Float64Array): number;
  yore_web_frame_shown(picture: number): void;
  yore_web_frame_done(picture: number): void;
  yore_web_end(): void;
}
interface GraphicsCalls {
  ys_shared_formats(
    formats: Uint32Array,
    capacity: number,
    device: Uint8Array,
    room: number,
  ): number;
  ys_shared_image(
    width: number,
    height: number,
    fourcc: number,
    modifierLow: number,
    modifierHigh: number,
    planes: Int32Array,
    count: number,
    opaque: number,
  ): number;
  ys_shared_pixels(
    slot: number,
    width: number,
    height: number,
    stride: number,
    pixels: Pointer,
    changed: Int32Array,
    opaque: number,
  ): number;
  ys_shared_drop(slot: number): number;
  ys_error(): unknown;
}
interface Callback {
  readonly ptr: Pointer;
  close(): void;
}
interface Runtime {
  dlopen(path: string, wanted: typeof symbols): { symbols: Calls };
  dlopen(path: string, wanted: typeof graphicsSymbols): { symbols: GraphicsCalls };
  readonly JSCallback: new (
    call: () => void,
    shape: { args: readonly []; returns: "void"; threadsafe: boolean },
  ) => Callback;
  readonly CString: new (at: Pointer) => unknown;
}

// web.c's enums, in its order.
const enum Command {
  Open = 1,
  Close,
  Load,
  Reload,
  Stop,
  Back,
  Forward,
  Resize,
  Show,
  Focus,
  Pointer,
  Scroll,
  Key,
  Commit,
  Preedit,
  Edit,
  Paste,
  Evaluate,
  Answer,
  Respond,
  Download,
  Theme,
  Html,
  Background,
}

const LOADS = ["started", "redirected", "committed", "finished"] as const;
const POINTER = { down: 1, up: 2, move: 3, enter: 4, leave: 5 } as const;
const GONE = ["it crashed", "it used too much memory", "it was stopped"] as const;

export interface WebRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface WebMenuItem {
  readonly label: string;
  /** A name for the items after it, which cannot be chosen. */
  readonly heading: boolean;
  readonly disabled: boolean;
  readonly selected: boolean;
}

/** What a page wants to know from the user; `WebPage.answer` answers. */
export type WebQuestion =
  | { readonly type: "alert"; readonly message: string }
  | { readonly type: "confirm"; readonly message: string }
  | { readonly type: "prompt"; readonly message: string; readonly text: string }
  /** The page would lose something if it were left. */
  | { readonly type: "leave"; readonly message: string }
  | {
      readonly type: "password";
      readonly host: string;
      readonly realm: string;
      readonly again: boolean;
    }
  | { readonly type: "files"; readonly accept: readonly string[]; readonly multiple: boolean }
  | { readonly type: "permission"; readonly what: string }
  | { readonly type: "menu"; readonly at: WebRect; readonly items: readonly WebMenuItem[] }
  | {
      readonly type: "save";
      readonly name: string;
      readonly address: string;
      readonly mime: string;
    };

export type WebPageEvent =
  /** There is a new picture (`WebPage.picture`). */
  | { readonly type: "picture" }
  | { readonly type: "title"; readonly title: string }
  | {
      readonly type: "location";
      readonly address: string;
      readonly back: boolean;
      readonly forward: boolean;
      /** How many pages it can go back. */
      readonly behind: number;
      /** It is a file's that the user opened, as the engine knows and not only
       *  WebKit says. */
      readonly local: boolean;
    }
  | { readonly type: "load"; readonly phase: (typeof LOADS)[number]; readonly address: string }
  | { readonly type: "progress"; readonly part: number }
  | {
      readonly type: "failed";
      readonly address: string;
      readonly why: string;
      /** The server cannot show that it is who the address says. */
      readonly identity: boolean;
    }
  /** A CSS cursor's name. */
  | { readonly type: "cursor"; readonly name: string }
  /** `opened`: the page it opened, which knows this one; `WebEngine.adopt`
   *  takes it. Null: only an address was asked for. */
  | { readonly type: "new-window"; readonly address: string; readonly opened: number | null }
  | { readonly type: "console"; readonly error: boolean; readonly text: string }
  | { readonly type: "asked"; readonly question: number; readonly about: WebQuestion }
  /** Nobody waits for the answer any more. */
  | { readonly type: "asked-over"; readonly question: number }
  | {
      readonly type: "context-menu";
      readonly x: number;
      readonly y: number;
      readonly editable: boolean;
      readonly link: string;
      readonly linkText: string;
      readonly image: string;
      readonly media: string;
      readonly selection: string;
    }
  | { readonly type: "text-input"; readonly active: boolean; readonly caret: WebRect }
  | { readonly type: "downloaded"; readonly path: string; readonly why: string }
  /** The process that ran the page is gone. */
  | { readonly type: "gone"; readonly why: string }
  | { readonly type: "fullscreen"; readonly on: boolean }
  | { readonly type: "closed" }
  /** What the bridge posted, as text. */
  | { readonly type: "message"; readonly text: string }
  /** The user followed a link that is no page's. */
  | { readonly type: "outside"; readonly address: string };

export interface WebRequest {
  readonly address: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
  /** Whose the page that is there is: its origin, or its address when the app
   *  answers that itself; "" when nobody's yet. */
  readonly page: string;
  /** It is for the next page itself, not for something in the one there. */
  readonly next: boolean;
}

export interface WebAnswer {
  readonly status: number;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body: string | Uint8Array;
}

export interface WebModifiers {
  readonly ctrl: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

export interface WebSize {
  readonly width: number;
  readonly height: number;
  /** Pixels to a logical one. */
  readonly scale: number;
}

export interface WebPageOptions extends WebSize {
  /** What it keeps goes with it, and no other page sees it. */
  readonly private?: boolean;
  /** Its own scripts do not run. */
  readonly noScripts?: boolean;
  /** It is content in a window of the app: links are the app's to follow. */
  readonly content?: boolean;
  /** What is behind it shows where it paints nothing. */
  readonly transparent?: boolean;
  /** It asks no computer for anything, whatever it shows; it is `private` too. */
  readonly offline?: boolean;
  /** A Content-Security-Policy on whatever it shows, in place of any that comes
   *  with a page or is written in it. Several are apart by commas. */
  readonly policy?: string;
  /** A script beside the page's own, in every document it shows:
   *  `webkit.messageHandlers.yore.postMessage(text)` reports a message. */
  readonly bridge?: string;
}

/** An editing command of WebKit's. */
export type WebEdit = "Copy" | "Cut" | "SelectAll" | "Undo" | "Redo";

export interface WebPage {
  /** Hears what the page did; what it did before is told first. */
  listen(heard: (event: WebPageEvent) => void): void;
  load(address: string): void;
  /** Shows `html`; relative addresses start from `base` ("": it has none, and
   *  is an origin of its own). `address`: what it stands in for. */
  html(html: string, base?: string, address?: string): void;
  reload(pastCache?: boolean): void;
  stop(): void;
  back(): void;
  forward(): void;
  resize(size: WebSize): void;
  /** Whether anybody can see it. */
  show(shown: boolean): void;
  focus(focused: boolean): void;
  pointer(
    phase: keyof typeof POINTER,
    x: number,
    y: number,
    /** 1 the left one, 2 the middle, 3 the right; those of `held` are down. */
    button: number,
    held: readonly number[],
    modifiers: WebModifiers,
  ): void;
  /** Scrolls by pixels, positive down and right. */
  scroll(
    x: number,
    y: number,
    dx: number,
    dy: number,
    precise: boolean,
    modifiers: WebModifiers,
  ): void;
  key(down: boolean, key: string, code: string, modifiers: WebModifiers): void;
  commit(text: string): void;
  /** Text being composed, with the caret after `caret` characters. */
  preedit(text: string, caret: number): void;
  edit(command: WebEdit): void;
  paste(text: string): void;
  /** Its value as text; `beside`: in the bridge's world. */
  evaluate(script: string, beside?: boolean): Promise<string>;
  /** `yes` is also a menu's item (-1: none). */
  answer(question: number, yes: boolean | number, ...values: readonly string[]): void;
  download(address: string): void;
  /** The newest picture not shown yet, as an image handle of the graphics
   *  library's, or null. The page draws another after `pictureShown`. */
  picture(): number | null;
  pictureShown(): void;
  close(): void;
}

export interface WebEngine {
  open(options: WebPageOptions): WebPage;
  /** Takes the page another one opened (`new-window`); null once closed. */
  adopt(opened: number): WebPage | null;
  theme(dark: boolean, reducedMotion: boolean): void;
  /** The process is about to end: nothing stays of a download that is not
   *  complete. */
  end(): void;
}

export interface WebEngineOptions {
  /** libyore-web.so, and the library that draws the app's windows. */
  readonly library: string;
  readonly graphics: string;
  /** The folder of the module WebKit's processes load (process.c). */
  readonly modules: string;
  /** Where cookies, sites' data and the cache are kept; null: nowhere. */
  readonly folders: { readonly data: string; readonly cache: string } | null;
  /** Kinds of address the app answers itself. `local`: files of this
   *  computer, which other pages cannot reach. */
  readonly schemes: readonly { readonly name: string; readonly local?: boolean }[];
  readonly languages: readonly string[];
  /** Where nothing can play a film or a sound (playsMedia): pages have none,
   *  and this style sheet says what stands in the place of one. */
  readonly noMedia?: string | undefined;
  request(request: WebRequest): Promise<WebAnswer>;
  /** Text a page put on the clipboard. */
  copied(text: string): void;
  /** The user had a download replace the file at `path`, and all of it is at
   *  `made`, beside that. Puts it there; false when it could not, of which it
   *  told the user. The page may be gone. */
  replace(made: string, path: string): Promise<boolean>;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Fields for C: each ends in a zero byte. */
function fieldBytes(values: readonly string[]): Uint8Array {
  return values.length
    ? encoder.encode(values.map((value) => `${value.replaceAll("\0", "")}\0`).join(""))
    : new Uint8Array(1);
}

function modifierBits(modifiers: WebModifiers, held: readonly number[] = []): number {
  let bits =
    (modifiers.ctrl ? 1 : 0) |
    (modifiers.shift ? 2 : 0) |
    (modifiers.alt ? 4 : 0) |
    (modifiers.meta ? 8 : 0);
  for (const button of held) bits |= 1 << (7 + button);
  return bits;
}

/** The question of an EV_ASK, or null for one this does not know. */
function questionOf(
  kind: number,
  n: (at: number) => number,
  fields: readonly string[],
): WebQuestion | null {
  const [first = "", second = "", third = ""] = fields;
  switch (kind) {
    case 1:
      return { type: "alert", message: first };
    case 2:
      return { type: "confirm", message: first };
    case 3:
      return { type: "prompt", message: first, text: second };
    case 4:
      return { type: "leave", message: first };
    case 5:
      return { type: "password", host: first, realm: second, again: n(2) !== 0 };
    case 6:
      return { type: "files", accept: first.split("\n").filter(Boolean), multiple: n(2) !== 0 };
    case 7:
      return { type: "permission", what: first };
    case 8:
      return {
        type: "menu",
        at: { x: n(2), y: n(3), width: n(4), height: n(5) },
        items: fields.map((line) => {
          const tab = line.indexOf("\t");
          const flags = line.slice(0, tab);
          return {
            label: line.slice(tab + 1),
            heading: flags.includes("g"),
            disabled: flags.includes("d"),
            selected: flags.includes("s"),
          };
        }),
      };
    case 9:
      return { type: "save", name: first, address: second, mime: third };
    default:
      return null;
  }
}

/** A page's event out of its number, numbers and fields; null for one that is
 *  not told as an event. */
export function webPageEvent(
  kind: number,
  n: (at: number) => number,
  fields: readonly string[],
): WebPageEvent | null {
  const [first = "", second = ""] = fields;
  switch (kind) {
    case 1:
      return { type: "picture" };
    case 2:
      return { type: "title", title: first };
    case 3:
      return {
        type: "location",
        address: first,
        back: n(0) !== 0,
        forward: n(1) !== 0,
        behind: n(2),
        local: n(3) !== 0,
      };
    case 4:
      return { type: "load", phase: LOADS[n(0)] ?? "finished", address: first };
    case 5:
      return { type: "progress", part: n(0) };
    case 6:
      return {
        type: "failed",
        address: first,
        why: n(0) === 2 ? "A web page sent you here by itself. Reload to go there." : second,
        identity: n(0) === 1,
      };
    case 7:
      return { type: "cursor", name: first };
    case 8:
      return { type: "new-window", address: first, opened: n(0) || null };
    case 9:
      return { type: "console", error: n(0) !== 0, text: first };
    case 10: {
      const about = questionOf(n(1), n, fields);
      return about && { type: "asked", question: n(0), about };
    }
    case 11:
      return { type: "asked-over", question: n(0) };
    case 12:
      return {
        type: "context-menu",
        x: n(0),
        y: n(1),
        editable: n(2) !== 0,
        link: first,
        linkText: second,
        image: fields[2] ?? "",
        media: fields[3] ?? "",
        selection: fields[4] ?? "",
      };
    case 13:
      return {
        type: "text-input",
        active: n(0) !== 0,
        caret: { x: n(2), y: n(3), width: n(4), height: n(5) },
      };
    case DOWNLOADED:
      return { type: "downloaded", path: first, why: second };
    case 18:
      return { type: "gone", why: GONE[n(0)] ?? "it ended" };
    case 19:
      return { type: "fullscreen", on: n(0) !== 0 };
    case 20:
      return { type: "closed" };
    case 21:
      return { type: "message", text: first };
    case 22:
      return { type: "outside", address: first };
    default:
      return null;
  }
}

const COPIED = 14;
const EVALUATED = 15;
const REQUEST = 16;
const DOWNLOADED = 17;
const VALUES = 10;
const FORMATS = 1024;
/** How long events are read before the app has its turn again. */
const TURN_MS = 8;
/** What an event's fields have room for; one with more has it for that turn. */
const ROOM = 64 * 1024;

/** `Name: value` lines as an object, names in lower case. */
function headersOf(lines: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const line of lines.split("\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) headers[line.slice(0, colon).toLowerCase()] = line.slice(colon + 1).trim();
  }
  return headers;
}

/** Starts WebKit, once in a process. Throws, saying why, where it cannot. */
export function startWebEngine(options: WebEngineOptions): WebEngine {
  const ffi = runtimeFFI as Runtime;
  const graphics = ffi.dlopen(options.graphics, graphicsSymbols).symbols;
  const calls = ffi.dlopen(options.library, symbols).symbols;

  interface Page {
    heard: ((event: WebPageEvent) => void) | null;
    /** What happened before anybody listened. */
    readonly early: WebPageEvent[];
    /** Its picture on the screen, and whether the engine was told of that. */
    showing: number;
    told: boolean;
    readonly opaque: boolean;
  }
  const pages = new Map<number, Page>();
  const evaluations = new Map<
    number,
    { readonly page: number; resolve(text: string): void; reject(error: Error): void }
  >();
  let nextPage = 1;
  let nextEvaluation = 1;

  const numbers = new Float64Array(8);
  const send = (
    command: Command,
    page: number,
    values: readonly number[] = [],
    text: Uint8Array | null = null,
  ) => {
    numbers.fill(0);
    numbers.set(values);
    calls.yore_web_send(command, page, numbers, text ?? new Uint8Array(1), text?.length ?? 0);
  };

  const values = new Float64Array(VALUES);
  let room = new Uint8Array(ROOM);
  const n = (at: number) => values[2 + at] ?? 0;

  function respond(number: number, answer: WebAnswer): void {
    // WebKit takes a page's type from one and what nosniff goes by from the other.
    const headers = answer.headers ?? {};
    const type = headers["content-type"] ?? "";
    const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}`);
    const head = fieldBytes([type, lines.join("\n")]);
    const body = typeof answer.body === "string" ? encoder.encode(answer.body) : answer.body;
    const whole = new Uint8Array(head.length + body.length);
    whole.set(head);
    whole.set(body, head.length);
    send(Command.Respond, 0, [number, answer.status, head.length], whole);
  }

  function request(number: number, bytes: Uint8Array, bodyAt: number, next: boolean): void {
    const [address = "", method = "GET", headers = "", page = ""] = decoder
      .decode(bytes.subarray(0, bodyAt))
      .split("\0");
    options
      .request({
        address,
        method,
        headers: headersOf(headers),
        body: bytes.slice(bodyAt),
        page,
        next,
      })
      .catch((error: unknown): WebAnswer => {
        console.error("[web] an address was not answered:", error);
        return { status: 500, headers: { "content-type": "text/plain" }, body: "It failed." };
      })
      .then((answer) => {
        respond(number, answer);
      })
      .catch((error: unknown) => {
        console.error("[web] an answer was not taken:", error);
      });
  }

  function read(length: number): void {
    const [kind = 0, id = 0] = values;
    const bytes = room.subarray(0, length);
    if (kind === REQUEST) {
      request(n(0), bytes, n(1), n(2) === 1);
      return;
    }
    const fields = length ? decoder.decode(bytes.subarray(0, length - 1)).split("\0") : [];
    if (kind === COPIED) {
      options.copied(fields[0] ?? "");
      return;
    }
    if (kind === EVALUATED) {
      const waiting = evaluations.get(n(0));
      evaluations.delete(n(0));
      if (n(1)) waiting?.resolve(fields[0] ?? "");
      else waiting?.reject(new Error(fields[0] ?? "The page gave no answer"));
      return;
    }
    const event = webPageEvent(kind, n, fields);
    if (!event) return;
    const [path = "", , made] = fields;
    if (kind === DOWNLOADED && made) {
      options.replace(made, path).then(
        (done) => {
          if (done) tell(id, event);
        },
        (error: unknown) => {
          console.error("[web] a download was not put in its place:", error);
        },
      );
    } else tell(id, event);
  }

  function tell(id: number, event: WebPageEvent): void {
    // A page another opened says things before the app has heard of it.
    if (event.type === "new-window" && event.opened !== null && !pages.has(event.opened))
      pages.set(event.opened, blank());
    const page = pages.get(id);
    if (!page) return;
    if (page.heard) page.heard(event);
    else page.early.push(event);
  }

  /** Reads what there is. `wake` is not called again before it is all read, so
   *  the rest of a long list is read in a turn of its own. */
  function readAll(): void {
    const end = performance.now() + TURN_MS;
    for (;;) {
      const length = calls.yore_web_next(values, room, room.length);
      if (length < 0) break;
      if (length > room.length) {
        room = new Uint8Array(length);
        continue;
      }
      try {
        read(length);
      } catch (error) {
        console.error("[web] an event was not handled:", error);
      }
      if (performance.now() > end) {
        setTimeout(readAll);
        break;
      }
    }
    if (room.length > ROOM) room = new Uint8Array(ROOM);
  }
  const wake = new ffi.JSCallback(readAll, { args: [], returns: "void", threadsafe: true });

  const formats = new Uint32Array(FORMATS * 3);
  const device = new Uint8Array(256);
  const count = Math.max(0, graphics.ys_shared_formats(formats, FORMATS, device, device.length));
  const devicePath = decoder.decode(device.subarray(0, device.indexOf(0)));
  const failure = calls.yore_web_start(
    wake.ptr,
    fieldBytes([
      options.folders?.data ?? "",
      options.folders?.cache ?? "",
      options.modules,
      options.schemes.map(({ name, local }) => (local ? `!${name}` : name)).join("\n"),
      options.languages.join("\n"),
      "",
      count ? devicePath : "",
      options.noMedia ?? "",
    ]),
    formats,
    count,
  );
  if (failure) {
    wake.close();
    throw new Error(String(new ffi.CString(failure)));
  }

  const blank = (opaque = true): Page => ({
    heard: null,
    early: [],
    showing: 0,
    told: false,
    opaque,
  });

  const out = new Float64Array(24);
  const o = (at: number) => out[at] ?? 0;
  /** The page's waiting picture as an image; its number stays with the page. */
  function picture(id: number, page: Page): number | null {
    const next = calls.yore_web_frame(id, out);
    if (!next) return null;
    const [width, height] = [o(0), o(1)];
    let image = 0;
    if (o(6) === 1)
      image = graphics.ys_shared_pixels(
        id,
        width,
        height,
        o(7),
        o(8),
        Int32Array.of(o(2), o(3), o(4), o(5)),
        page.opaque ? 1 : 0,
      );
    else if (o(6) === 2)
      image = graphics.ys_shared_image(
        width,
        height,
        o(7),
        o(8),
        o(9),
        Int32Array.from(out.subarray(11, 11 + o(10) * 3)),
        o(10),
        page.opaque ? 1 : 0,
      );
    if (!image)
      console.error("[web] a page's picture cannot be shown:", String(graphics.ys_error()));
    // The one before is on the screen no more.
    if (page.showing) {
      if (!page.told) calls.yore_web_frame_shown(page.showing);
      calls.yore_web_frame_done(page.showing);
    }
    page.showing = next;
    page.told = false;
    return image || null;
  }

  function pageOf(id: number, page: Page): WebPage {
    const tell = (
      command: Command,
      numbers: readonly number[] = [],
      ...text: readonly string[]
    ) => {
      if (pages.get(id) === page) send(command, id, numbers, text.length ? fieldBytes(text) : null);
    };
    const made: WebPage = {
      listen(heard) {
        page.heard = heard;
        for (const event of page.early.splice(0)) heard(event);
      },
      load: (address) => {
        tell(Command.Load, [], address);
      },
      html: (html, base = "", address = "") => {
        tell(Command.Html, [], html, base, address);
      },
      reload: (pastCache = false) => {
        tell(Command.Reload, [pastCache ? 1 : 0]);
      },
      stop: () => {
        tell(Command.Stop);
      },
      back: () => {
        tell(Command.Back);
      },
      forward: () => {
        tell(Command.Forward);
      },
      resize: ({ width, height, scale }) => {
        tell(Command.Resize, [width, height, scale]);
      },
      show: (shown) => {
        tell(Command.Show, [shown ? 1 : 0]);
      },
      focus: (focused) => {
        tell(Command.Focus, [focused ? 1 : 0]);
      },
      pointer: (phase, x, y, button, held, modifiers) => {
        tell(Command.Pointer, [POINTER[phase], x, y, button, modifierBits(modifiers, held)]);
      },
      scroll: (x, y, dx, dy, precise, modifiers) => {
        // WebKit counts the way the content moves.
        tell(Command.Scroll, [x, y, -dx, -dy, modifierBits(modifiers), precise ? 1 : 0]);
      },
      key: (down, key, code, modifiers) => {
        tell(Command.Key, [
          down ? 1 : 0,
          keycodeOf(code),
          keysymOf(key, code),
          modifierBits(modifiers),
        ]);
      },
      commit: (text) => {
        tell(Command.Commit, [], text);
      },
      preedit: (text, caret) => {
        tell(Command.Preedit, [caret], text);
      },
      edit: (command) => {
        tell(Command.Edit, [], command);
      },
      paste: (text) => {
        tell(Command.Paste, [], text);
      },
      evaluate: (script, beside = false) =>
        new Promise((resolve, reject) => {
          if (pages.get(id) !== page) {
            reject(new Error("The page is closed"));
            return;
          }
          const number = nextEvaluation++;
          evaluations.set(number, { page: id, resolve, reject });
          tell(Command.Evaluate, [number, beside ? 1 : 0], script);
        }),
      answer: (question, yes, ...given) => {
        tell(Command.Answer, [question, typeof yes === "number" ? yes : yes ? 1 : 0], ...given);
      },
      download: (address) => {
        tell(Command.Download, [], address);
      },
      picture: () => (pages.get(id) === page ? picture(id, page) : null),
      pictureShown() {
        if (!page.showing || page.told) return;
        page.told = true;
        calls.yore_web_frame_shown(page.showing);
      },
      close() {
        if (pages.get(id) !== page) return;
        if (page.showing) {
          made.pictureShown();
          calls.yore_web_frame_done(page.showing);
          page.showing = 0;
        }
        tell(Command.Close);
        pages.delete(id);
        graphics.ys_shared_drop(id);
        for (const [number, waiting] of evaluations) {
          if (waiting.page !== id) continue;
          evaluations.delete(number);
          waiting.reject(new Error("The page is closed"));
        }
      },
    };
    return made;
  }

  return {
    open(wanted) {
      const id = nextPage++;
      const page = blank(!wanted.transparent);
      pages.set(id, page);
      const flags =
        (wanted.private ? 1 : 0) |
        (wanted.noScripts ? 2 : 0) |
        (wanted.content ? 4 : 0) |
        (wanted.offline ? 8 : 0);
      send(
        Command.Open,
        id,
        [wanted.width, wanted.height, wanted.scale, flags],
        fieldBytes([wanted.policy ?? "", wanted.bridge ?? ""]),
      );
      if (wanted.transparent) send(Command.Background, id, [0, 0, 0, 0]);
      return pageOf(id, page);
    },
    adopt(opened) {
      const page = pages.get(opened);
      return page && !page.heard ? pageOf(opened, page) : null;
    },
    theme(dark, reducedMotion) {
      send(Command.Theme, 0, [dark ? 1 : 0, reducedMotion ? 1 : 0]);
    },
    end() {
      calls.yore_web_end();
    },
  };
}
