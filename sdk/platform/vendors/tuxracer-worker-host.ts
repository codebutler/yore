// Tux Racer's worker-only browser compatibility host.
//
// The vendored game is an ES module written for a page: WebGL2 on
// `#game-canvas`, a HUD of seven id-addressed nodes (spans whose innerText it
// sets, a 2D speed gauge and a touch stick canvas), `new Image` for textures,
// Howler for sound and document-level keyboard and mouse listeners. In its
// worker this host supplies exactly those: WebGL from the transferred canvas
// (an OffscreenCanvas in a browser, the ANGLE bridge on native), the HUD drawn
// each frame into a second transferred 2D canvas laid over the game, images
// decoded in the worker, and HTML5 audio elements whose sound the session
// plays through the desktop's media transport. The session exchanges only plain values.

/* eslint-disable */
// @ts-nocheck — compatibility adapter for the vendored Tux Racer build.

import { watchCanvasCommits } from "../worker-canvas-commits.ts";
import { NativeWorkerWebGLCanvas } from "../native/webgl/worker-canvas.ts";
import { createLegacyWorkerInputEvent } from "./legacy-worker-input-event.ts";
import { FetchXmlHttpRequest } from "./fetch-xml-http-request.ts";

/** What the worker asks the session to do with a sound. */
export type TuxracerAudioRequest =
  | { readonly op: "load"; readonly id: number; readonly url: string; readonly volume: number }
  | {
      readonly op: "play";
      readonly id: number;
      readonly offset: number;
    }
  | { readonly op: "stop"; readonly id: number }
  | { readonly op: "volume"; readonly id: number; readonly value: number };

/** The session's answer to a sound's "load". */
export type TuxracerAudioReply =
  | { readonly id: number; readonly duration: number }
  | { readonly id: number; readonly error: string };

export interface TuxracerHostOptions {
  /** The site root: the game and its assets load from under it. */
  readonly root: string;
  /** CSS pixels per surface pixel. */
  readonly scale: number;
  /** The surface's size in CSS pixels. */
  readonly width: number;
  readonly height: number;
  onAudio(request: TuxracerAudioRequest): void;
  /** A trace line (the session's debug flag). */
  log?(text: string): void;
  /** A frame threw: the game's loop has stopped. */
  onFatal(message: string): void;
}

export interface TuxracerWorkerHost {
  /** The game's WebGL2 surface; `onCommit` fires once per turn it drew. */
  gameCanvas(value: unknown, onCommit: () => void): Promise<unknown>;
  /** The HUD's 2D surface; `onFrame` fires after each frame drawn into it. */
  hudCanvas(value: unknown, onFrame: () => void): unknown;
  start(): Promise<void>;
  dispatchInput(data: { readonly ev: "mouse" | "key"; readonly kind: string }): void;
  resize(width: number, height: number): void;
  audio(reply: TuxracerAudioReply): void;
  stop(): void;
}

const noop = () => {};

function eventSurface(extra) {
  const events = new EventTarget();
  return Object.assign(events, {
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
    ...extra,
  });
}

function rect(width, height) {
  return { x: 0, y: 0, left: 0, top: 0, width, height, right: width, bottom: height };
}

/** One HUD text: the vendor sets innerText, the HUD draws it. */
function hudText(initial) {
  return { innerText: initial, textContent: initial, style: {} };
}

// The old page stylesheet, in CSS pixels: 2rem bold Verdana with a 0.1rem
// black stroke, icons at most 2rem, a 200px gauge in the bottom-right corner.
const REM = 16;
const ICON = 2 * REM;
const GAUGE = 200;

export async function installTuxracerWorkerHost(
  options: TuxracerHostOptions,
): Promise<TuxracerWorkerHost> {
  const { root, scale } = options;
  let cssWidth = options.width;
  let cssHeight = options.height;
  let game = null;
  let webglView = null;
  let hud = null;
  let onHudFrame = noop;
  let running = null;
  let stopped = false;
  let frames = 0;
  const log = options.log ?? noop;

  if (typeof XMLHttpRequest === "undefined") self.XMLHttpRequest = FetchXmlHttpRequest;
  if (!self.location)
    Object.defineProperty(self, "location", {
      configurable: true,
      value: { href: root, protocol: new URL(root).protocol, hash: "", search: "" },
    });

  // Canvases and images: the browser worker's own, or CanvasKit's on native.
  const native = typeof OffscreenCanvas === "undefined";
  const kit = native
    ? await (await import("./kit-offscreen-canvas.ts")).loadKitCanvasRuntime(root)
    : null;
  const Offscreen = kit ? kit.OffscreenCanvas : OffscreenCanvas;
  const fontFamily = kit ? "sans-serif" : "Verdana, sans-serif";
  if (kit) self.OffscreenCanvas = kit.OffscreenCanvas;
  if (kit) self.Image = kit.Image;
  else {
    // A browser worker has no Image: decode with createImageBitmap, and let
    // drawImage and texImage2D take the element by its bitmap.
    const BITMAP = Symbol("bitmap");
    class WorkerImage extends EventTarget {
      width = 0;
      height = 0;
      complete = false;
      crossOrigin = null;
      onload = null;
      onerror = null;
      #src = "";
      get naturalWidth() {
        return this.width;
      }
      get naturalHeight() {
        return this.height;
      }
      get src() {
        return this.#src;
      }
      set src(url) {
        this.#src = url;
        void (async () => {
          try {
            const response = await fetch(new URL(url, root));
            if (!response.ok) throw new Error(`${url}: ${response.status}`);
            const bitmap = await createImageBitmap(await response.blob());
            this[BITMAP] = bitmap;
            this.width = bitmap.width;
            this.height = bitmap.height;
            this.complete = true;
            const event = new Event("load");
            this.dispatchEvent(event);
            this.onload?.(event);
          } catch {
            const event = new Event("error");
            this.dispatchEvent(event);
            this.onerror?.(event);
          }
        })();
      }
    }
    const unwrap = (source) => (source && source[BITMAP]) || source;
    const draw = OffscreenCanvasRenderingContext2D.prototype.drawImage;
    OffscreenCanvasRenderingContext2D.prototype.drawImage = function (source, ...rest) {
      return draw.call(this, unwrap(source), ...rest);
    };
    for (const Context of [self.WebGL2RenderingContext, self.WebGLRenderingContext]) {
      if (!Context) continue;
      const upload = Context.prototype.texImage2D;
      Context.prototype.texImage2D = function (...args) {
        args[args.length - 1] = unwrap(args[args.length - 1]);
        return upload.apply(this, args);
      };
    }
    self.Image = WorkerImage;
  }

  // Howler: no AudioContext in a worker, so it takes its HTML5 path; these
  // elements report what the session's media found and keep their own clock.
  // Each element's volume (Howler sets it before every play) and mute go to
  // its sound in the session.
  delete self.AudioContext;
  delete self.webkitAudioContext;
  const audios = new Map();
  let nextAudio = 1;
  class WorkerAudio extends EventTarget {
    #id = nextAudio++;
    #src = "";
    #offset = 0;
    #startedAt = 0;
    #timer = 0;
    #volume = 1;
    #muted = false;
    duration = NaN;
    readyState = 0;
    paused = true;
    ended = false;
    loop = false;
    playbackRate = 1;
    preload = "auto";
    // Howler listens for canplaythrough only on elements that have the
    // handler property (it falls back to "canplay" otherwise).
    oncanplaythrough = null;
    _unlocked = false;
    constructor(src) {
      super();
      audios.set(this.#id, this);
      if (src) this.src = src;
    }
    get volume() {
      return this.#volume;
    }
    set volume(value) {
      const level = Math.max(0, Math.min(1, Number(value)));
      if (Number.isNaN(level) || level === this.#volume) return;
      this.#volume = level;
      this.#level();
    }
    get muted() {
      return this.#muted;
    }
    set muted(value) {
      if (!!value === this.#muted) return;
      this.#muted = !!value;
      this.#level();
    }
    #level() {
      options.onAudio({ op: "volume", id: this.#id, value: this.#muted ? 0 : this.#volume });
    }
    canPlayType(type) {
      return /mpeg|mp3|wav|ogg/.test(String(type)) ? "probably" : "";
    }
    get src() {
      return this.#src;
    }
    set src(url) {
      if (!url || url === this.#src) return;
      this.#src = url;
      // Howler's unlock probe is a tiny inline WAV: nothing to play.
      if (url.startsWith("data:")) return;
      this.readyState = 0;
      options.onAudio({
        op: "load",
        id: this.#id,
        url: new URL(url, root).href,
        volume: this.#muted ? 0 : this.#volume,
      });
    }
    load() {}
    get currentTime() {
      if (this.paused) return this.#offset;
      const played = ((performance.now() - this.#startedAt) / 1000) * this.playbackRate;
      return Math.min(this.duration || 0, this.#offset + played);
    }
    set currentTime(value) {
      this.#offset = Math.max(0, Number(value) || 0);
      if (!this.paused) this.#start();
    }
    #start() {
      clearTimeout(this.#timer);
      this.#startedAt = performance.now();
      options.onAudio({
        op: "play",
        id: this.#id,
        offset: this.#offset,
      });
      const left = ((this.duration || 0) - this.#offset) / this.playbackRate;
      this.#timer = setTimeout(() => this.#finish(), Math.max(0, left * 1000));
    }
    #finish() {
      this.#offset = this.duration || 0;
      this.paused = true;
      this.ended = true;
      this.dispatchEvent(new Event("ended"));
    }
    play() {
      if (this.readyState < 4 || !this.paused) return Promise.resolve();
      this.paused = false;
      this.ended = false;
      this.#start();
      this.dispatchEvent(new Event("play"));
      return Promise.resolve();
    }
    pause() {
      if (this.paused) return;
      this.#offset = this.currentTime;
      this.paused = true;
      clearTimeout(this.#timer);
      options.onAudio({ op: "stop", id: this.#id });
      this.dispatchEvent(new Event("pause"));
    }
    loaded(reply) {
      if ("error" in reply) {
        this.dispatchEvent(new Event("error"));
        return;
      }
      this.duration = reply.duration;
      this.readyState = 4;
      this.dispatchEvent(new Event("loadedmetadata"));
      this.dispatchEvent(new Event("canplay"));
      this.dispatchEvent(new Event("canplaythrough"));
    }
    stopNow() {
      clearTimeout(this.#timer);
      if (!this.paused) options.onAudio({ op: "stop", id: this.#id });
      this.paused = true;
    }
  }
  self.Audio = WorkerAudio;

  // The HUD: what the vendor addresses by id, and the 2D canvases it draws.
  const text = {
    "game-time-minutes": hudText("00"),
    "game-time-seconds": hudText("00"),
    "game-time-deciseconds": hudText("00"),
    "game-points": hudText("000"),
    "game-speed-text": hudText("000"),
  };
  const speedCanvas = Object.assign(new Offscreen(1, 1), {
    id: "game-speed-canvas",
    style: {},
    getBoundingClientRect: () => rect(GAUGE, GAUGE),
  });
  const stickCanvas = Object.assign(new Offscreen(1, 1), {
    id: "game-touch-stick-canvas",
    style: {},
    getBoundingClientRect: () => rect(cssWidth, cssHeight),
  });
  const icon = (path) => {
    const image = new self.Image();
    image.src = new URL(`vendor/tuxracer/assets/hud/${path}`, root).href;
    return image;
  };
  const timeIcon = icon("time.webp");
  const pointsIcon = icon("herring.webp");

  self.document = eventSurface({
    getElementById: (id) =>
      id === "game-canvas"
        ? game
        : id === "game-speed-canvas"
          ? speedCanvas
          : id === "game-touch-stick-canvas"
            ? stickCanvas
            : (text[id] ?? null),
    createElement: () => ({ style: {}, addEventListener: noop, setAttribute: noop }),
    documentElement: { style: {} },
    body: { style: {}, appendChild: noop },
    hidden: false,
    visibilityState: "visible",
    hasFocus: () => true,
  });
  self.window = self;
  for (const [name, value] of Object.entries({
    devicePixelRatio: scale,
    innerWidth: cssWidth,
    innerHeight: cssHeight,
    // Howler sniffs these; Bun's navigator has only some of them.
    navigator: {
      userAgent: self.navigator?.userAgent ?? "",
      appVersion: self.navigator?.appVersion ?? "",
      vendor: self.navigator?.vendor ?? "",
      platform: self.navigator?.platform ?? "",
      language: self.navigator?.language ?? "en-US",
    },
  }))
    Object.defineProperty(self, name, { value, configurable: true, writable: true });
  if (typeof self.requestAnimationFrame !== "function") {
    self.requestAnimationFrame = (callback) => setTimeout(() => callback(performance.now()), 16);
    self.cancelAnimationFrame = clearTimeout;
  }
  // Each frame the game draws, the HUD is drawn after it.
  const frame = self.requestAnimationFrame.bind(self);
  self.requestAnimationFrame = (callback) =>
    frame((time) => {
      if (stopped) return;
      frames++;
      if (frames % 120 === 1) log(`frame ${frames} (${game?.width}x${game?.height})`);
      try {
        callback(time);
        drawHud();
      } catch (error) {
        // The game schedules its next frame last, so it has stopped: say so
        // rather than leave a frozen picture.
        log(`frame ${frames} threw: ${error?.stack ?? error}`);
        stopped = true;
        options.onFatal(error instanceof Error ? error.message : String(error));
      }
    });

  function outlined(context, value, x, y, size, stroke) {
    context.font = `bold ${size}px ${fontFamily}`;
    context.lineJoin = "round";
    context.fillStyle = "#fff";
    context.fillText(value, x, y);
    context.lineWidth = stroke;
    context.strokeStyle = "#000";
    context.strokeText(value, x, y);
    return context.measureText(value).width;
  }

  function iconWidth(image) {
    if (!image.complete || !image.height) return 0;
    return Math.min(ICON, (image.width / image.height) * ICON);
  }

  // The HUD is redrawn (and its frame published) only when what it shows
  // changed: the texts (the gauge's sweep follows the speed text), the icons
  // arriving, the stick being dragged, or the size.
  let shown = "";
  let pointerMoved = false;
  function drawHud() {
    if (!hud) return;
    const key = [
      ...Object.values(text).map((node) => node.innerText),
      timeIcon.complete,
      pointsIcon.complete,
      cssWidth,
      cssHeight,
    ].join("|");
    if (key === shown && !pointerMoved) return;
    shown = key;
    pointerMoved = false;
    const context = hud.getContext("2d");
    if (
      hud.width !== Math.round(cssWidth * scale) ||
      hud.height !== Math.round(cssHeight * scale)
    ) {
      hud.width = Math.round(cssWidth * scale);
      hud.height = Math.round(cssHeight * scale);
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, hud.width, hud.height);
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.textBaseline = "middle";
    context.textAlign = "left";
    const big = 2 * REM;
    const line = 5 + big / 2 + 4;

    // Time, top left: the clock icon, MM:SS, then the deciseconds smaller.
    let x = 5;
    const timeWidth = iconWidth(timeIcon);
    if (timeWidth) context.drawImage(timeIcon, x, line - ICON / 2, timeWidth, ICON);
    x += timeWidth + 4;
    const clock = `${text["game-time-minutes"].innerText}:${text["game-time-seconds"].innerText}`;
    x += outlined(context, clock, x, line, big, 0.1 * REM) + 0.2 * REM;
    outlined(
      context,
      text["game-time-deciseconds"].innerText,
      x,
      line - big / 4,
      1.1 * REM,
      0.07 * REM,
    );

    // Herring, top right: the count, then its icon at the edge.
    const pointsWidth = iconWidth(pointsIcon);
    let right = cssWidth - 5;
    if (pointsWidth) {
      right -= pointsWidth;
      context.drawImage(pointsIcon, right, line - ICON / 2, pointsWidth, ICON);
      right -= 4;
    }
    context.textAlign = "right";
    outlined(context, text["game-points"].innerText, right, line, big, 0.1 * REM);

    // Speed, bottom right: the gauge the vendor drew, the number centred on it.
    const gx = cssWidth - GAUGE;
    const gy = cssHeight - GAUGE;
    if (speedCanvas.width > 1) context.drawImage(speedCanvas, gx, gy, GAUGE, GAUGE);
    context.textAlign = "center";
    outlined(
      context,
      text["game-speed-text"].innerText,
      gx + GAUGE / 2,
      gy + GAUGE / 2,
      3 * REM,
      0.15 * REM,
    );

    // The touch stick, over everything.
    if (stickCanvas.width > 1) context.drawImage(stickCanvas, 0, 0, cssWidth, cssHeight);
    onHudFrame();
  }

  function surfaceOf(value) {
    return Object.assign(value, {
      id: "game-canvas",
      style: value.style ?? {},
      getBoundingClientRect: () => rect(cssWidth, cssHeight),
      focus: noop,
    });
  }

  return {
    async gameCanvas(value, onCommit) {
      if (value.type === "native-webgl-surface") {
        const { openPlatformWorkerWebGL } = await import("../webgl-worker.ts");
        webglView = await openPlatformWorkerWebGL(value, { alpha: false, antialias: false });
        if (!webglView) throw new Error("Tux Racer requires a WebGL2 worker surface");
        // The game reads GL constants off the global constructor.
        self.WebGL2RenderingContext = webglView.gl.constructor;
        game = surfaceOf(new NativeWorkerWebGLCanvas(webglView));
        watchCanvasCommits(game, () => {
          if (webglView?.commit()) onCommit();
        });
      } else {
        game = surfaceOf(value);
        watchCanvasCommits(game, onCommit);
      }
      return game;
    },
    hudCanvas(value, onFrame) {
      hud =
        value.type === "native-pixel-surface" ? new Offscreen(value.width, value.height) : value;
      onHudFrame = onFrame;
      return hud;
    },
    async start() {
      // The vendor builds its projection matrix only when the backing store
      // differs from the box it measures, so its first frame must see one.
      game.width = 1;
      game.height = 1;
      const { startGame } = await import(new URL("vendor/tuxracer/tuxracer.mjs", root).href);
      if (stopped) return;
      running = await startGame({ assetBase: new URL("vendor/tuxracer/", root).href });
      if (stopped) running.stop();
    },
    dispatchInput(data) {
      const x = data.fx != null ? data.fx * cssWidth : 0;
      const y = data.fy != null ? data.fy * cssHeight : 0;
      const event = createLegacyWorkerInputEvent(
        data.kind,
        { ...data, x, y },
        { view: self, detail: "reported" },
      );
      Object.assign(event, { x, y });
      if (data.ev === "mouse") pointerMoved = true;
      self.document.dispatchEvent(event);
    },
    resize(width, height) {
      if (width < 1 || height < 1) return;
      cssWidth = width;
      cssHeight = height;
      self.innerWidth = width;
      self.innerHeight = height;
    },
    audio(reply) {
      audios.get(reply.id)?.loaded(reply);
    },
    stop() {
      stopped = true;
      running?.stop();
      for (const audio of audios.values()) audio.stopNow();
      webglView?.dispose();
      webglView = null;
    },
  };
}
