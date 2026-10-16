// Retained injected-engine canvas with a composed boot-status overlay.
// Native canvas, resize and engine lifetime belong to the private capability;
// the composition root supplies each engine's service dependencies.

import type {
  EngineSurfaceAction,
  EngineSurfaceKind,
  EngineSurfaceLoad,
  EngineSurfaceLocation,
  EngineSurfaceLocationChange,
  EngineSurfaceState,
} from "../../../platform/renderer/types.ts";
import { registerEngineOwner, noticeEngineBusy } from "../engine-services.ts";
import {
  engineSessionFactory,
  type EngineSession,
  type EngineSessionFactory,
} from "../engine-sessions.ts";
import { Canvas } from "./canvas.ts";
import { Box } from "./box.ts";
import { Widget } from "./widget.ts";
import { EmptyState } from "./empty-state.ts";
import { windowColor } from "./widget.ts";
import { EmptyNote } from "./empty-note.ts";
import { effect, signal, type ReadSignal } from "../../../std/signal.ts";
import { Window } from "./window.ts";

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
 * with `engine`, then `load` an address. The desktop supplies factories and
 * services; the renderer owns native canvas lifetime. Exclusive engines
 * report `onBusy` when another engine holds their shared runtime slot.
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
  #state: EngineSurfaceState;
  /** A Canvas-backed engine's display, then any layers the session adds
   *  over it, once it has started. */
  #canvases: Canvas[] = [];
  #stage: Box | null = null;
  #session: EngineSession | null = null;
  #starting: AbortController | null = null;
  #overlay: EmptyState | null = null;
  readonly #statusHandlers = new Set<(message: string) => void>();
  readonly #titleHandlers = new Set<(title: string) => void>();
  readonly #locationHandlers = new Set<(sample: EngineSurfaceLocationSample) => void>();
  readonly #newWindowHandlers = new Set<(url: string) => void>();
  /** A load made while the session was still starting. */
  #pendingLoad: EngineSurfaceLoad | null = null;
  /** What the session was started with, for a reload after it failed. */
  #lastLoad: EngineSurfaceLoad | null = null;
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
    this.#state = { kind, parked: false };
    this.#publish();
    this.grow().minW(0).minH(0).relative().clip();
    this.own(registerEngineOwner(this.id, () => this.#ownerWindow()));
    this.onEngineSurfaceOverlayEvent(({ message }) => this.#showOverlay(message));
    this.onResize((sample) => {
      if (sample.id === this.id)
        for (const canvas of this.#canvases) canvas.w(sample.width).h(sample.height);
    });
    this.own(() => {
      this.#starting?.abort();
      void this.#session?.dispose();
      this.#session = null;
    });
    const gone = new AbortController();
    this.own(() => gone.abort());
    this.onEngineSurfaceBusyEvent((event) =>
      noticeEngineBusy({ engine: event.engine, holder: event.holder, signal: gone.signal }),
    );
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
    for (const handler of this.#statusHandlers) handler(message);
  }

  /** A Canvas-backed engine needs no renderer capability: the surface is a
   *  plain container around its Canvas. */
  #publish(): this {
    const composed = !!engineSessionFactory(this.#state.kind);
    return this.content({ engineSurface: composed ? undefined : this.#state });
  }

  #setState(changes: Partial<EngineSurfaceState>): this {
    const parked = this.#state.parked;
    this.#state = { ...this.#state, ...changes };
    this.#stage?.hidden(this.#state.parked);
    if (parked !== this.#state.parked) this.#session?.park?.(this.#state.parked);
    return this.#publish();
  }

  #startSession(factory: EngineSessionFactory, options: EngineSurfaceLoad): void {
    if (this.#stage) return; // an engine starts once
    this.#lastLoad = options;
    // The stage holds the engine's canvases, below the loading overlay.
    const stage = new Box().absolute().inset(0).hidden(this.#state.parked);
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
      status: (message: string) => this.#status(message),
      title: (title: string) => {
        for (const handler of this.#titleHandlers) handler(title);
      },
      overlay: (message: string | null) => this.#showOverlay(message),
      location: (location: EngineSurfaceLocation, change: EngineSurfaceLocationChange) => {
        for (const handler of this.#locationHandlers) handler({ location, change });
      },
      newWindow: (url: string) => {
        for (const handler of this.#newWindowHandlers) handler(url);
      },
    };
    factory.start(canvas, options, events, starting.signal, stageApi).then(
      (session) => {
        if (starting.signal.aborted) {
          void session.dispose();
          return;
        }
        this.#session = session;
        if (this.#state.parked) session.park?.(true);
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

  #write(action: EngineSurfaceAction): this {
    if (this.lifecycle !== "mounted") return this;
    const response = this.invokeRenderer({
      type: "engine-surface",
      id: this.id,
      action,
    });
    if (response.type !== "none") throw new Error("renderer returned an engine-surface value");
    return this;
  }

  /**
   * The registered engine identity. It can
   * change only until the first `load`.
   *
   * @wren-design
   */
  engine(value: EngineSurfaceKind): this {
    if (value === this.#state.kind) return this;
    this.#state = { ...this.#state, kind: value };
    return this.#publish();
  }

  /** Which engine runs. */
  getEngine(): EngineSurfaceKind {
    return this.#state.kind;
  }

  /**
   * Loads an address: `doom://sp`, `classicube://game`, `tuxracer://game`,
   * or a web or YoreNet page for Gecko. The first load starts the engine.
   * DOOM runs once: a later load is ignored.
   *
   * @example
   * ```ts
   * import { EngineSurface } from "../../sdk/gui/toolkit.ts";
   * new EngineSurface("doom").load({ url: "doom://sp", arguments: ["-skill", "2"] });
   * ```
   */
  load(options: EngineSurfaceLoad): this {
    if (this.lifecycle === "mounted") this.#loaded.set(true);
    const factory = engineSessionFactory(this.#state.kind);
    if (factory) {
      if (this.lifecycle !== "mounted") return this;
      if (this.#session) this.#session.load?.(options);
      else if (this.#stage) this.#pendingLoad = options;
      else this.#startSession(factory, options);
      return this;
    }
    return this.#write({ type: "load", options });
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
    if (engineSessionFactory(this.#state.kind)) {
      if (this.#session) this.#session.reload?.();
      else if (!this.#stage && this.#lastLoad) this.load(this.#lastLoad);
      return this;
    }
    return this.#write({ type: "reload" });
  }

  /** Goes back a page (Gecko). */
  back(): this {
    if (engineSessionFactory(this.#state.kind)) {
      this.#session?.back?.();
      return this;
    }
    return this.#write({ type: "back" });
  }

  /** Goes forward a page (Gecko). */
  forward(): this {
    if (engineSessionFactory(this.#state.kind)) {
      this.#session?.forward?.();
      return this;
    }
    return this.#write({ type: "forward" });
  }

  /** Hides the surface and pauses its drawing; the engine keeps its state. */
  park(): this {
    return this.#setState({ parked: true });
  }

  /** Shows a parked surface again. */
  unpark(): this {
    return this.#setState({ parked: false });
  }

  /**
   * The engine reports what it is doing ("Loading…", "Ready", "Idle",
   * "Error: …").
   *
   * @wren-design
   */
  onStatus(handler: (message: string) => void): this {
    this.#statusHandlers.add(handler);
    return this.onEngineSurfaceStatusEvent((event) => handler(event.message));
  }

  /** The engine could not start: another engine is running (the user is told to quit it). */
  onBusy(handler: (sample: EngineSurfaceBusySample) => void): this {
    return this.onEngineSurfaceBusyEvent((event) =>
      handler({ engine: event.engine, holder: event.holder }),
    );
  }

  /** The page's location changed (Gecko). */
  onLocation(handler: (sample: EngineSurfaceLocationSample) => void): this {
    this.#locationHandlers.add(handler);
    return this.onEngineSurfaceLocationEvent((event) =>
      handler({ location: event.location, change: event.change }),
    );
  }

  /** The page's title changed (Gecko). */
  onTitle(handler: (title: string) => void): this {
    this.#titleHandlers.add(handler);
    return this.onEngineSurfaceTitleEvent((event) => handler(event.title));
  }

  /** The page asked for a new window with this address (Gecko). */
  onNewWindow(handler: (url: string) => void): this {
    this.#newWindowHandlers.add(handler);
    return this.onEngineSurfaceNewWindowEvent((event) => handler(event.url));
  }
}
