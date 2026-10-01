// Retained injected-engine canvas. Native canvas, overlay, resize, and engine
// lifetime are owned by the renderer-private capability; the desktop services
// an engine needs (Gecko's disc, sockets and prompts) come from the shell
// (../engine-services.ts), never from the program.

import type {
  EngineSurfaceAction,
  EngineSurfaceKind,
  EngineSurfaceLoad,
  EngineSurfaceLocation,
  EngineSurfaceLocationChange,
  EngineSurfaceState,
} from "../../../platform/renderer/types.ts";
import { geckoServices, noticeEngineBusy } from "../engine-services.ts";
import { Widget } from "./widget.ts";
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
 * A game or browser engine running in a box: DOOM, ClassiCube, Tux Racer, or
 * the Gecko web browser. Choose it with `engine`, then `load` an
 * address; the engine starts on the first load and runs until the surface is
 * disposed. DOOM and ClassiCube cannot run beside another such engine (theirs
 * share the browser's globals): a load while one runs tells the user to quit
 * it first and reports `onBusy`.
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
  /** Whether it has loaded anything. */
  readonly #loaded = signal(false);
  /** "Not running" until the first `load`. */
  readonly #emptyNote = new EmptyNote(
    () => !this.#loaded.get(),
    (note) => this.child(note),
  );

  /** A surface for an engine (Tux Racer if none is given). */
  constructor(kind: EngineSurfaceKind = "tuxracer") {
    super("engine-surface");
    this.#state = this.#withKind({ kind, parked: false });
    this.content({ engineSurface: this.#state });
    this.grow().minW(0).minH(0).relative().clip();
    const gone = new AbortController();
    this.own(() => gone.abort());
    this.onEngineSurfaceBusyEvent((event) =>
      noticeEngineBusy({ engine: event.engine, holder: event.holder, signal: gone.signal }),
    );
  }

  #withKind(state: EngineSurfaceState): EngineSurfaceState {
    const { controller: _, ...rest } = state;
    if (state.kind !== "gecko") return rest;
    const gecko = geckoServices(() => this.#ownerWindow());
    return gecko ? { ...rest, controller: { gecko } } : rest;
  }

  #ownerWindow(): Window | null {
    for (let node = this.parent; node; node = node.parent) {
      if (node instanceof Window) return node;
    }
    return null;
  }

  #setState(changes: Partial<EngineSurfaceState>): this {
    this.#state = { ...this.#state, ...changes };
    return this.content({ engineSurface: this.#state });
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
   * Which engine runs: "doom", "classicube", "tuxracer" or "gecko". It can
   * change only until the first `load`.
   *
   * @wren-design
   */
  engine(value: EngineSurfaceKind): this {
    if (value === this.#state.kind) return this;
    this.#state = this.#withKind({ ...this.#state, kind: value });
    return this.content({ engineSurface: this.#state });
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
   * new EngineSurface("doom").load({ url: "doom://sp", doom: { extraArgs: ["-skill", "2"] } });
   * ```
   */
  load(options: EngineSurfaceLoad): this {
    if (this.lifecycle === "mounted") this.#loaded.set(true);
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
    return this.#write({ type: "reload" });
  }

  /** Goes back a page (Gecko). */
  back(): this {
    return this.#write({ type: "back" });
  }

  /** Goes forward a page (Gecko). */
  forward(): this {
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
    return this.onEngineSurfaceLocationEvent((event) =>
      handler({ location: event.location, change: event.change }),
    );
  }

  /** The page's title changed (Gecko). */
  onTitle(handler: (title: string) => void): this {
    return this.onEngineSurfaceTitleEvent((event) => handler(event.title));
  }

  /** The page asked for a new window with this address (Gecko). */
  onNewWindow(handler: (url: string) => void): this {
    return this.onEngineSurfaceNewWindowEvent((event) => handler(event.url));
  }
}
