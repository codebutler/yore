import { requiredValue as checkedInvariant } from "../../required-value.ts";
// The slice of a web page Greenfield touches, for its worker. Greenfield is
// written for a document: it makes canvases with document.createElement,
// draws cursors and server-side decorations in 2D, paces its renderer with
// requestAnimationFrame, decodes shm buffers with createImageBitmap, and
// renders its scene with WebGL on one canvas. The shell shows every surface in
// a desktop window of its own, so that scene is never presented; it gets a
// GL that accepts the calls and draws nothing, instead of a GPU context
// that uploads every guest frame for a picture nobody sees.
//
// In a browser worker the 2D canvases are real OffscreenCanvases; on the
// native desktop they are CanvasKit's (kit-offscreen-canvas.ts), which also
// supplies ImageData and createImageBitmap. Anything Greenfield reaches for
// beyond this is absent, as in any worker, and fails where it is used.

import { promiseFrom } from "../../../std/promise.ts";
type AnyRecord = Record<PropertyKey, unknown>;

/** The pointer Greenfield asked the page for. */
export type GreenfieldPageCursor =
  | { readonly name: string }
  | {
      readonly width: number;
      readonly height: number;
      readonly data: Uint8ClampedArray;
      readonly hotspotX: number;
      readonly hotspotY: number;
    };

/** What the worker needs back from the page it installed. */
export interface GreenfieldPage {
  /** `fn` hears each pointer change Greenfield makes (it sets the page's
   *  cursor style: a named shape, `url(<picture>) x y`, or none). */
  onCursor(fn: (cursor: GreenfieldPageCursor) => void): void;
  /** The desktop size the stand-in body and screen report. */
  setOutputSize(width: number, height: number): void;
  /** RGBA pixels of a bitmap Greenfield decoded (`width × height`). */
  pixels(bitmap: unknown, width: number, height: number): Uint8ClampedArray;
  /** The clipboard `navigator.clipboard` stands for (text only, so Greenfield
   *  takes its text selection path). `readText` resolves null when there is
   *  nothing it may give. */
  setClipboard(clipboard: GreenfieldPageClipboard): void;
  /** The page gains focus: `window`'s focus listeners run. */
  focus(): void;
}

export interface GreenfieldPageClipboard {
  readText(): Promise<string | null>;
  writeText(text: string): void;
}

const RECT = { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 };

class StandInElement {
  id = "";
  tabIndex = -1;
  draggable = false;
  style: Record<string, string> = {};
  oncontextmenu: unknown = null;
  addEventListener(): void {}
  removeEventListener(): void {}
  appendChild<T>(child: T): T {
    return child;
  }
  prepend(): void {}
  removeChild<T>(child: T): T {
    return child;
  }
  setPointerCapture(): void {}
  releasePointerCapture(): void {}
  focus(): void {}
  getBoundingClientRect() {
    return { ...RECT };
  }
  get clientLeft(): number {
    return 0;
  }
  get clientTop(): number {
    return 0;
  }
  get clientWidth(): number {
    return 0;
  }
  get clientHeight(): number {
    return 0;
  }
}

// WebGL constants Greenfield compares against; every other name reads 0.
const GL_CONSTANTS: Record<string, number> = { NO_ERROR: 0, CONTEXT_LOST_WEBGL: 0x9242 };

/** A WebGL context that accepts every call and draws nothing (the scene is
 *  never presented, see above). Objects are fresh empty values; shaders and
 *  programs report success. */
function nullWebGL(canvas: object): object {
  const answers: Record<string, (...args: unknown[]) => unknown> = {
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getShaderInfoLog: () => "",
    getProgramInfoLog: () => "",
    getAttribLocation: () => 0,
    getError: () => 0,
    isContextLost: () => false,
    getExtension: () => null,
    getSupportedExtensions: () => [],
    getContextAttributes: () => ({}),
  };
  return new Proxy(
    {},
    {
      get: (_target, name) => {
        if (typeof name !== "string") return undefined;
        if (name === "canvas") return canvas;
        if (name === "drawingBufferWidth" || name === "drawingBufferHeight") return 1;
        if (/^[A-Z][A-Z0-9_]*$/.test(name)) return GL_CONSTANTS[name] ?? 0;
        if (name in answers) return answers[name];
        if (name.startsWith("create")) return () => ({});
        return () => undefined;
      },
    },
  );
}

/** Installs the page on the worker's global and returns what reads it back. */
export async function installGreenfieldPage(root: string): Promise<GreenfieldPage> {
  const scope = globalThis as unknown as AnyRecord;
  const output = { width: 1, height: 1 };

  // Cursor pictures: Greenfield draws one into a canvas and sets the page's
  // cursor to that canvas's data URL. The URL here is a token for the
  // picture's pixels, read back when the style is set.
  const pictures = new Map<string, { width: number; height: number; data: Uint8ClampedArray }>();
  let nextPicture = 0;
  let cursorListener: ((cursor: GreenfieldPageCursor) => void) | null = null;
  const setCursorStyle = (value: string) => {
    const style = value.trim();
    const picture = /^url\(['"]?([^'")]+)['"]?\)\s*(-?\d+(?:\.\d+)?)?\s*(-?\d+(?:\.\d+)?)?/.exec(
      style,
    );
    if (picture) {
      const pixels = pictures.get(checkedInvariant(picture[1], "required picture[1]"));
      if (!pixels) return;
      cursorListener?.({
        ...pixels,
        data: new Uint8ClampedArray(pixels.data),
        hotspotX: Number(picture.at(2) ?? 0),
        hotspotY: Number(picture.at(3) ?? 0),
      });
      return;
    }
    const name = style === "" || style === "unset" || style === "auto" ? "default" : style;
    cursorListener?.({ name });
  };

  type Canvas2D = {
    width: number;
    height: number;
    getContext(kind: "2d", attributes?: unknown): AnyRecord | null;
  };
  let Backing: new (width: number, height: number) => Canvas2D;
  if (typeof OffscreenCanvas === "undefined") {
    const kit = await (await import("../kit-offscreen-canvas.ts")).loadKitCanvasRuntime(root);
    Backing = kit.OffscreenCanvas as typeof Backing;
    scope.ImageData = kit.ImageData;
    scope.createImageBitmap = kit.createImageBitmap;
  } else Backing = OffscreenCanvas as unknown as typeof Backing;

  // Greenfield picks a keyboard layout from the page's languages; a native
  // worker's navigator has none, so they come from the runtime's locale.
  const nav = scope.navigator as AnyRecord | undefined;
  if (typeof nav?.language !== "string") {
    const language = Intl.DateTimeFormat().resolvedOptions().locale;
    Object.defineProperty(scope, "navigator", {
      configurable: true,
      value: {
        userAgent: typeof nav?.userAgent === "string" ? nav.userAgent : "",
        hardwareConcurrency:
          typeof nav?.hardwareConcurrency === "number" ? nav.hardwareConcurrency : 1,
        language,
        languages: [language],
      },
    });
  }
  // The clipboard: Greenfield reads the page's when the page gains focus and
  // writes it when a client sets a selection. A worker's navigator has none.
  let clipboard: GreenfieldPageClipboard | null = null;
  Object.defineProperty(scope.navigator, "clipboard", {
    configurable: true,
    value: {
      async readText() {
        const text = clipboard ? await clipboard.readText() : null;
        // Code 0 is the refusal Greenfield ignores (nothing to offer).
        if (text === null) throw Object.assign(new Error("No clipboard text"), { code: 0 });
        return text;
      },
      writeText(text: string) {
        return promiseFrom(() => {
          clipboard?.writeText(text);
        });
      },
    },
  });
  const windowListeners = new Map<string, Set<(event: unknown) => void>>();
  // The scene watches its driver canvas for layout changes; the stand-in
  // is never laid out, so its observer never reports.
  scope.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  if (typeof scope.requestAnimationFrame !== "function") {
    scope.requestAnimationFrame = (callback: (time: number) => void) =>
      setTimeout(() => {
        callback(performance.now());
      }, 16);
    scope.cancelAnimationFrame = (handle: ReturnType<typeof setTimeout>) => {
      clearTimeout(handle);
    };
  }

  // A canvas element: a 2D backing (made on first use), or the null scene GL.
  class StandInCanvas extends StandInElement {
    #width = 300;
    #height = 150;
    #backing: Canvas2D | null = null;
    #context: AnyRecord | null = null;
    get width(): number {
      return this.#width;
    }
    set width(value: number) {
      this.#width = Math.max(0, value | 0);
      if (this.#backing) this.#backing.width = Math.max(1, this.#width);
    }
    get height(): number {
      return this.#height;
    }
    set height(value: number) {
      this.#height = Math.max(0, value | 0);
      if (this.#backing) this.#backing.height = Math.max(1, this.#height);
    }
    backing(): Canvas2D {
      return (this.#backing ??= new Backing(Math.max(1, this.#width), Math.max(1, this.#height)));
    }
    getContext(kind: string, attributes?: unknown): unknown {
      if (kind === "webgl" || kind === "experimental-webgl") return nullWebGL(this);
      if (kind !== "2d") return null;
      if (this.#context) return this.#context;
      const context = this.backing().getContext("2d", attributes);
      if (!context) return null;
      // The context answers `canvas` with this element, and takes other
      // elements where it takes an image.
      const unwrap = (value: unknown) => (value instanceof StandInCanvas ? value.backing() : value);
      this.#context = new Proxy(context, {
        get: (target, name) => {
          if (name === "canvas") return this;
          const value = target[name];
          return typeof value === "function"
            ? (...args: unknown[]) =>
                (value as (...a: unknown[]) => unknown).apply(target, args.map(unwrap))
            : value;
        },
        set: (target, name, value) => {
          target[name] = value;
          return true;
        },
      });
      return this.#context;
    }
    // Only the cursor picture asks for a data URL: its token (above).
    toDataURL(): string {
      const backing = this.backing();
      const width = backing.width;
      const height = backing.height;
      const context = backing.getContext("2d");
      if (!context) return "data:,";
      const image = (context.getImageData as (...a: number[]) => { data: Uint8ClampedArray })(
        0,
        0,
        width,
        height,
      );
      const token = `yore-cursor:${String(++nextPicture)}`;
      pictures.set(token, { width, height, data: new Uint8ClampedArray(image.data) });
      // Greenfield sets the style right after; keep only the latest few.
      for (const key of [...pictures.keys()].slice(0, -4)) pictures.delete(key);
      return token;
    }
  }

  // The body and root element measure as the desktop: popup placement keeps
  // a popup inside them.
  class StandInBody extends StandInElement {
    override get clientWidth(): number {
      return output.width;
    }
    override get clientHeight(): number {
      return output.height;
    }
  }

  const body = new StandInBody();
  // The page's cursor is the body's: Greenfield sets body.style.cursor.
  body.style = new Proxy({} as Record<string, string>, {
    set: (target, name, value) => {
      target[name as string] = String(value);
      if (name === "cursor") setCursorStyle(String(value));
      return true;
    },
  });
  const document = {
    body,
    documentElement: new StandInBody(),
    baseURI: root,
    currentScript: null,
    visibilityState: "visible",
    createElement: (tag: string) =>
      tag.toLowerCase() === "canvas" ? new StandInCanvas() : new StandInElement(),
    querySelector: () => null,
    hasFocus: () => true,
    addEventListener(): void {},
    removeEventListener(): void {},
  };
  const screen = {
    get width() {
      return output.width;
    },
    get height() {
      return output.height;
    },
    orientation: undefined,
  };
  scope.document = document;
  scope.screen ??= screen;
  scope.window ??= {
    document,
    screen,
    get navigator() {
      return scope.navigator;
    },
    crypto: scope.crypto,
    ErrorEvent: scope.ErrorEvent,
    setTimeout: setTimeout.bind(globalThis),
    setInterval: setInterval.bind(globalThis),
    clearTimeout: clearTimeout.bind(globalThis),
    clearInterval: clearInterval.bind(globalThis),
    devicePixelRatio: 1,
    get innerWidth() {
      return output.width;
    },
    get innerHeight() {
      return output.height;
    },
    addEventListener(type: string, listener: (event: unknown) => void): void {
      let set = windowListeners.get(type);
      if (!set) windowListeners.set(type, (set = new Set()));
      set.add(listener);
    },
    removeEventListener(type: string, listener: (event: unknown) => void): void {
      windowListeners.get(type)?.delete(listener);
    },
  };

  // Reading a decoded bitmap back: the native one carries its pixels; a
  // browser ImageBitmap is drawn into a reused 2D canvas.
  let staging: { canvas: Canvas2D; context: AnyRecord } | null = null;
  const pixels = (bitmap: unknown, width: number, height: number): Uint8ClampedArray => {
    const data = (bitmap as { data?: unknown }).data;
    if (data instanceof Uint8ClampedArray) return new Uint8ClampedArray(data);
    if (!staging) {
      const canvas = new Backing(width, height);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      if (!context) throw new Error("Wayland surface: 2d context unavailable");
      staging = { canvas, context };
    }
    const { canvas, context } = staging;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    } else (context.clearRect as (...a: number[]) => void)(0, 0, width, height);
    (context.drawImage as (image: unknown, x: number, y: number) => void)(bitmap, 0, 0);
    const image = (context.getImageData as (...a: number[]) => { data: Uint8ClampedArray })(
      0,
      0,
      width,
      height,
    );
    return image.data;
  };

  return {
    onCursor(fn) {
      cursorListener = fn;
    },
    setOutputSize(width, height) {
      output.width = width;
      output.height = height;
    },
    pixels,
    setClipboard(value) {
      clipboard = value;
    },
    focus() {
      // A copy: a listener may remove itself.
      for (const listener of Array.from(windowListeners.get("focus") ?? []))
        try {
          listener({ type: "focus" });
        } catch (error) {
          console.warn("[wayland] focus listener failed", error);
        }
    },
  };
}
