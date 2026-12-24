// A controller over an engine session: the surface composes a Canvas (plus
// any layers the session asks for) and a boot-status overlay, and starts the
// session its host offers for its identity (the `sessions` host service of the
// environment it is mounted in; the desktop's are shell/engines.ts). The
// engine draws on that Canvas, so it runs on every renderer and host.

import type {
  EngineSurfaceKind,
  EngineSurfaceLoad,
  EngineSurfaceLocation,
  EngineSurfaceLocationChange,
} from "../../../platform/renderer/types.ts";
import type { EngineSession, EngineSessionFactory } from "../engine-sessions.ts";
import { Canvas } from "./canvas.ts";
import { Box } from "./box.ts";
import { Widget } from "./widget.ts";
import { EmptyState } from "./empty-state.ts";
import { windowColor } from "./widget.ts";
import { EmptyNote } from "./empty-note.ts";
import { effect, signal, type ReadSignal } from "../../../std/signal.ts";
import { Window } from "./window.ts";
import { Listeners } from "../listeners.ts";

/** Where an engine's page went, and how it got there. */
export interface EngineSurfaceLocationSample {
  /** The page's location. */
  readonly location: EngineSurfaceLocation;
  /** How the engine got there: "same", "redirect", "navigate" or "seed". */
  readonly change: EngineSurfaceLocationChange;
}

/** An engine could not start because another one is running. */
export interface EngineSurfaceBusySample {
  /** The engine that could not start ("DOOM"). */
  readonly engine: string;
  /** The engine that is running ("ClassiCube"). */
  readonly holder: string;
}

/**
 * A registered game or browser engine running in a box. Choose its identity
 * with `engine`, then `load` an address. The desktop supplies each engine and
 * its services; the engine draws on an ordinary Canvas inside the box.
 *
 * @example
 * ```wren
 * import "gui/engines" for EngineSurface
 * var game = EngineSurface.new("tuxracer")
 * game.onStatus {|e| System.print(e.message) }
 * ```
 *
 * @example
 * ```ts
 * import { EngineSurface } from "../../sdk/gui/toolkit.ts";
 * const browser = new EngineSurface("gecko").onTitle((title) => window.title(title));
 * browser.load({ url: "https://example.com" });
 * ```
 *
 * @wren-control icon=cpu size=320x240 min=80x60 event=Status
 * @wren-category Engines
 */
export class EngineSurface extends Widget {
  #kind: EngineSurfaceKind;
  #parked = false;
  /** A Canvas-backed engine's display, then any layers the session adds
   *  over it, once it has started. */
  #canvases: Canvas[] = [];
  #stage: Box | null = null;
  #session: EngineSession | null = null;
  /** Counts the web pages asked for, so that a later one is not undone. */
  #loads = 0;
  #starting: AbortController | null = null;
  #overlay: EmptyState | null = null;
  readonly #statusHandlers = new Listeners<(message: string) => void>();
  readonly #titleHandlers = new Listeners<(title: string) => void>();
  readonly #locationHandlers = new Listeners<(sample: EngineSurfaceLocationSample) => void>();
  readonly #newWindowHandlers = new Listeners<(url: string, opened: number | null) => void>();
  readonly #pageCloseHandlers = new Listeners<() => void>();
  readonly #consoleHandlers = new Listeners<(level: "log" | "error", text: string) => void>();
  readonly #busyHandlers = new Listeners<(sample: EngineSurfaceBusySample) => void>();
  /** A load made while the session was still starting. */
  #pendingLoad: EngineSurfaceLoad | null = null;
  /** What the session was started with, for a reload after it failed. */
  #lastLoad: EngineSurfaceLoad | null = null;
  /** A load asked for before the surface was mounted (the latest). */
  #detachedLoad: EngineSurfaceLoad | null = null;
  /** Whether it has loaded anything. */
  readonly #loaded = signal(false);
  /** "Not running" until the first `load`. */
  readonly #emptyNote = new EmptyNote(
    () => !this.#loaded.get(),
    (note) => this.child(note),
  );

  /** A surface for a registered engine; an unselected surface cannot load. */
  constructor(kind: EngineSurfaceKind = "") {
    super("engine-surface");
    this.#kind = kind;
    this.grow().minW(0).minH(0).relative().clip();
    this.onResize((sample) => {
      if (sample.id === this.id)
        for (const canvas of this.#canvases) canvas.w(sample.width).h(sample.height);
    });
    this.own(() => {
      this.#starting?.abort();
      void this.#session?.dispose();
      this.#session = null;
    });
  }

  #ownerWindow(): Window | null {
    for (let node = this.parent; node; node = node.parent) {
      if (node instanceof Window) return node;
    }
    return null;
  }

  #showOverlay(message: string | null): void {
    if (!message) {
      this.#overlay?.text("").hidden();
      return;
    }
    if (!this.#overlay) {
      this.#overlay = new EmptyState(message, { variant: "overlay" })
        .background(windowColor())
        .p(16)
        .size(14);
      this.child(this.#overlay);
    }
    this.#overlay.text(message).hidden(false);
  }

  #status(message: string): void {
    for (const handler of this.#statusHandlers.values()) handler(message);
  }

  #setParked(parked: boolean): this {
    if (parked === this.#parked) return this;
    this.#parked = parked;
    this.#stage?.hidden(parked);
    this.#session?.park?.(parked);
    return this;
  }

  #startSession(factory: EngineSessionFactory, options: EngineSurfaceLoad): void {
    if (this.#stage) return; // an engine starts once
    this.#lastLoad = options;
    this.#overlay?.dispose();
    this.#overlay = null;
    // The stage holds the engine's canvases, below the loading overlay.
    const stage = new Box().absolute().inset(0).hidden(this.#parked);
    this.#stage = stage;
    this.child(stage);
    // A canvas is a replaced element: insets alone leave it at its backing
    // size, so each follows the surface's measured box (and onResize after).
    const layer = (): Canvas => {
      const box = this.measureLayout();
      const canvas = new Canvas().absolute().inset(0).w(box.width).h(box.height);
      this.#canvases.push(canvas);
      stage.child(canvas);
      return canvas;
    };
    const canvas = layer().opaque().tabIndex(0).capturesInput().keepFocused().noOutline();
    const stageApi = { layer: () => layer().noPointer(), owner: () => this.#ownerWindow() };
    const starting = new AbortController();
    this.#starting = starting;
    this.#showOverlay(`Loading ${factory.label}…`);
    this.#status("Loading…");
    const events = {
      status: (message: string) => {
        this.#status(message);
      },
      stopped: () => {
        this.#starting?.abort();
        this.#starting = null;
        this.#pendingLoad = null;
        const session = this.#session;
        this.#session = null;
        void session?.dispose();
        this.#stage?.dispose();
        this.#stage = null;
        this.#canvases = [];
      },
      title: (title: string) => {
        for (const handler of this.#titleHandlers.values()) handler(title);
      },
      overlay: (message: string | null) => {
        this.#showOverlay(message);
      },
      location: (location: EngineSurfaceLocation, change: EngineSurfaceLocationChange) => {
        for (const handler of this.#locationHandlers.values()) handler({ location, change });
      },
      newWindow: (url: string, opened?: number) => {
        for (const handler of this.#newWindowHandlers.values()) handler(url, opened ?? null);
      },
      closed: () => {
        for (const handler of this.#pageCloseHandlers.values()) handler();
      },
      console: (level: "log" | "error", text: string) => {
        for (const handler of this.#consoleHandlers.values()) handler(level, text);
      },
    };
    factory.start(canvas, options, events, starting.signal, stageApi).then(
      (session) => {
        if (starting.signal.aborted) {
          void session.dispose();
          return;
        }
        this.#session = session;
        if (this.#parked) session.park?.(true);
        if (!session.ownsStatus) {
          this.#showOverlay(null);
          this.#status("Ready");
        }
        const pending = this.#pendingLoad;
        this.#pendingLoad = null;
        if (pending) session.load?.(pending);
      },
      (error: unknown) => {
        if (starting.signal.aborted) return;
        const message = `Error: ${error instanceof Error ? error.message : String(error)}`;
        this.#showOverlay(message);
        this.#status(message);
        // A later load or reload starts it again (a cancelled first-use
        // install, a disc that failed to download).
        this.#starting = null;
        this.#stage?.dispose();
        this.#stage = null;
        this.#canvases = [];
        const pending = this.#pendingLoad;
        this.#pendingLoad = null;
        if (pending) this.load(pending);
      },
    );
  }

  /**
   * The registered engine identity. It can
   * change only until the first `load`.
   *
   * @wren-design
   */
  engine(value: EngineSurfaceKind): this {
    if (this.#stage || this.#session) return this;
    this.#kind = value;
    return this;
  }

  /** Which engine runs. */
  getEngine(): EngineSurfaceKind {
    return this.#kind;
  }

  /**
   * Loads an address: `doom://sp`, `classicube://game`, `tuxracer://game`,
   * or a web or YoreNet page for a browser engine. The first load starts the engine.
   * DOOM runs once: a later load is ignored.
   *
   * @example
   * ```ts
   * import { EngineSurface } from "../../sdk/gui/toolkit.ts";
   * new EngineSurface("doom").load({ url: "doom://sp", arguments: ["-skill", "2"] });
   * ```
   */
  load(options: EngineSurfaceLoad): this {
    if (this.lifecycle !== "mounted") {
      // Loaded before it is shown: the latest request runs once it is
      // mounted — a session on a host, or the "needs a desktop" report on a
      // root that has none.
      if (this.lifecycle === "detached") {
        const first = this.#detachedLoad === null;
        this.#detachedLoad = options;
        if (first)
          this.afterMount(() => {
            const pending = this.#detachedLoad;
            this.#detachedLoad = null;
            if (pending) this.load(pending);
          });
      }
      return this;
    }
    // An address of the engine's own (doom:) names what comes with it.
    if (!options.url.startsWith(`${this.#kind}:`)) {
      const load = ++this.#loads;
      const allowed = this.webAccessAllows(() => {
        if (load === this.#loads && this.lifecycle === "mounted") this.load(options);
      });
      if (!allowed) return this;
    }
    this.#loaded.set(true);
    this.#lastLoad = options;
    if (this.#session) {
      this.#session.load?.(options);
      return this;
    }
    if (this.#stage) {
      this.#pendingLoad = options;
      return this;
    }
    // A session is its host's (a window, a worker, a fetch): only a surface
    // on a host starts one. A headless mount (a design-time preview's
    // recording renderer) has none. The request is kept for a reload.
    const services = this.hostServices;
    if (!services) {
      this.#lastLoad = options;
      this.#status("Error: an engine needs a desktop to run in");
      return this;
    }
    const factory = services.sessions?.engine(this.#kind) ?? null;
    if (!factory) {
      // Reload tries again, in case the host offers the engine by then.
      this.#lastLoad = options;
      const message = `Error: no engine named "${this.#kind}"`;
      this.#showOverlay(message);
      this.#status(message);
      return this;
    }
    this.#startSession(factory, options);
    return this;
  }

  /**
   * The note shown while it has no program ("" shows none).
   *
   * @wren-design label=Empty_Text
   * @wren-default "Not running"
   */
  empty(text: string): this {
    this.#emptyNote.set(text);
    return this;
  }

  /** The note shown while it has no program. */
  getEmpty(): string {
    return this.#emptyNote.get();
  }

  /** Follows a signal of the note shown while it has no program (see `empty`). */
  bindEmpty(text: ReadSignal<string>): this {
    return this.own(effect(() => this.empty(text.get())));
  }

  /** Loads the current address again. */
  reload(): this {
    if (this.#session) this.#session.reload?.();
    else if (!this.#stage && this.#lastLoad) this.load(this.#lastLoad);
    return this;
  }

  /** Goes back a page (a browser engine). */
  back(): this {
    this.#session?.back?.();
    return this;
  }

  /** Goes forward a page (a browser engine). */
  forward(): this {
    this.#session?.forward?.();
    return this;
  }

  /** Evaluate JavaScript in the current page (a browser engine). */
  evaluate(js: string): Promise<string> {
    return this.#session?.evaluate?.(js) ?? Promise.reject(new Error("Page is not ready"));
  }

  /** Hides the surface and pauses its drawing; the engine keeps its state. */
  park(): this {
    return this.#setParked(true);
  }

  /** Shows a parked surface again. */
  unpark(): this {
    return this.#setParked(false);
  }

  /**
   * The engine reports what it is doing ("Loading…", "Ready", "Idle",
   * "Error: …").
   *
   * @wren-design
   */
  onStatus(handler: (message: string) => void): this {
    this.#statusHandlers.add(handler);
    return this;
  }

  /** The engine could not start: another engine is running. Today's engines
   *  each run in a worker of their own, so none reports it. */
  onBusy(handler: (sample: EngineSurfaceBusySample) => void): this {
    this.#busyHandlers.add(handler);
    return this;
  }

  /** The page's location changed (a browser engine). */
  onLocation(handler: (sample: EngineSurfaceLocationSample) => void): this {
    this.#locationHandlers.add(handler);
    return this;
  }

  /** The page's title changed (a browser engine). */
  onTitle(handler: (title: string) => void): this {
    this.#titleHandlers.add(handler);
    return this;
  }

  /**
   * The page asked for a new window with this address (a browser engine).
   * `opened`, where it is not null, is the page the engine made for it
   * already: another surface's `load` with it shows that page, which can talk
   * to the one that opened it (a sign-in window).
   */
  onNewWindow(handler: (url: string, opened: number | null) => void): this {
    this.#newWindowHandlers.add(handler);
    return this;
  }

  /** The page closed itself, as a sign-in window does when it is done (a browser engine). */
  onPageClose(handler: () => void): this {
    this.#pageCloseHandlers.add(handler);
    return this;
  }

  /** Page console messages and engine diagnostics (a browser engine). */
  onConsole(handler: (level: "log" | "error", text: string) => void): this {
    this.#consoleHandlers.add(handler);
    return this;
  }
}
