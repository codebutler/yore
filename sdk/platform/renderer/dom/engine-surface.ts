// Renderer-private native realization for the retained EngineSurface widget.

import { createClassicubeEngine } from "../../vendors/classicube.ts";
import { createDoomEngine } from "../../vendors/doom.ts";
import { createGeckoEngine } from "../../vendors/gecko.ts";
import { createTuxRacerEngine } from "../../vendors/tuxracer.ts";
import { EngineBusyError } from "../../emscripten-slot.ts";
import {
  claimEngineSlot,
  engineLabel,
  holdsSlot,
  type EngineSlotClaim,
} from "../../engine-slots.ts";
import { hostsEnabled, invalidateHostedDescendant } from "./compositor.ts";
import type {
  EngineSurfaceAction,
  EngineSurfaceController,
  EngineSurfaceLoad,
  EngineSurfaceLocation,
  EngineSurfaceLocationChange,
  EngineSurfaceState,
} from "../engine-surface-contract.ts";

export interface EngineSurfaceCallbacks {
  readonly onStatus: (message: string) => void;
  readonly onLocation: (
    location: EngineSurfaceLocation,
    change: EngineSurfaceLocationChange,
  ) => void;
  readonly onTitle: (title: string) => void;
  readonly onNewWindow: (url: string) => void;
  /** The engine could not start: `holder` holds the emscripten slot. */
  readonly onBusy: (engine: string, holder: string) => void;
}

export interface EngineSurfaceHandlers {
  /** Commit actual canvas pixels to a compositing host; absent for direct presentation. */
  readonly onFrame?: () => void;
  readonly onStatus: (message: string) => void;
  readonly onOverlay: (message: string | null) => void;
  readonly onLocation: (
    location: EngineSurfaceLocation,
    change: EngineSurfaceLocationChange,
  ) => void;
  readonly onTitle: (title: string) => void;
  readonly onNewWindow: (url: string) => void;
  readonly controller?: EngineSurfaceController;
}

export interface EngineSurfaceEngine {
  load(options: EngineSurfaceLoad): Promise<void>;
  reload(): Promise<void>;
  back?: () => Promise<void>;
  forward?: () => Promise<void>;
  resize(width: number, height: number): Promise<void>;
  /** The surface is parked (hidden, not laid out): stop work nobody sees.
   *  `unpark` is the matching resume. Optional for engines with none. */
  park?: () => void;
  unpark?: () => void;
  dispose(): void;
}

export class EngineSurface {
  #state: EngineSurfaceState;
  #engine: EngineSurfaceEngine | null = null;
  #slot: EngineSlotClaim | null = null;
  /** The engine has completed a load (its slot then stays held until dispose). */
  #ran = false;
  #resizeFrame = 0;
  #disposed = false;
  readonly #canvas: HTMLCanvasElement;
  readonly #overlay: HTMLElement;
  readonly #observer: ResizeObserver;

  constructor(
    private readonly host: HTMLElement,
    state: EngineSurfaceState,
    private readonly callbacks: EngineSurfaceCallbacks,
  ) {
    this.#state = state;

    const canvas = document.createElement("canvas");
    canvas.style.display = "block";
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.position = "absolute";
    canvas.style.inset = "0";
    canvas.style.visibility = "hidden";
    host.append(canvas);
    this.#canvas = canvas;

    const overlay = document.createElement("div");
    overlay.style.position = "absolute";
    overlay.style.inset = "0";
    overlay.style.display = "grid";
    overlay.style.placeItems = "center";
    overlay.style.padding = "16px";
    overlay.style.textAlign = "center";
    overlay.style.font = "14px/1.4 VT323,monospace";
    overlay.style.color = "rgb(var(--c-fg)/0.7)";
    overlay.style.background = "var(--bg-window)";
    overlay.style.pointerEvents = "none";
    overlay.style.whiteSpace = "pre-wrap";
    // Blank until the engine reports progress: an unloaded surface (one just
    // placed on a form) has nothing to say.
    overlay.textContent = "";
    host.append(overlay);
    this.#overlay = overlay;

    this.#observer = new ResizeObserver(() => {
      if (this.#resizeFrame) cancelAnimationFrame(this.#resizeFrame);
      this.#resizeFrame = requestAnimationFrame(() => {
        this.#resizeFrame = 0;
        this.#syncSize();
      });
    });
    this.#observer.observe(host);
    this.#applyParked();
  }

  update(state: EngineSurfaceState): void {
    if (state.kind !== this.#state.kind && this.#engine) {
      throw new Error("an engine-surface kind cannot change once its engine has started");
    }
    const parkedChanged = state.parked !== this.#state.parked;
    this.#state = state;
    if (parkedChanged) this.#applyParked();
  }

  command(action: EngineSurfaceAction): void {
    let engine: EngineSurfaceEngine;
    try {
      engine = this.#ensureEngine();
    } catch (error) {
      if (!(error instanceof EngineBusyError)) throw error;
      const name = engineLabel(this.#state.kind);
      this.#overlay.style.display = "grid";
      this.#overlay.textContent = `Only one game engine can run at a time. Quit ${error.holderLabel} first.`;
      this.callbacks.onBusy(name, error.holderLabel);
      this.callbacks.onStatus("Idle");
      return;
    }
    let operation: Promise<void>;
    switch (action.type) {
      case "load":
        operation = engine.load(action.options);
        break;
      case "reload":
        operation = engine.reload();
        break;
      case "back":
        operation = engine.back?.() ?? Promise.resolve();
        break;
      case "forward":
        operation = engine.forward?.() ?? Promise.resolve();
        break;
    }
    void operation.then(
      () => {
        this.#ran = true;
      },
      (error: unknown) => this.#failed(error),
    );
  }

  #failed(error: unknown): void {
    // An engine that holds the slot and whose first load failed never ran:
    // give the slot back (and drop the engine) so a later load can start one.
    if (!this.#ran && this.#slot) {
      this.#engine?.dispose();
      this.#engine = null;
      this.#slot.release();
      this.#slot = null;
    }
    const message = error instanceof Error ? error.message : String(error);
    const display = `Error: ${message || "Engine operation failed"}`;
    this.#overlay.style.display = "grid";
    this.#overlay.textContent = display;
    this.callbacks.onStatus(display);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#resizeFrame) cancelAnimationFrame(this.#resizeFrame);
    this.#observer.disconnect();
    this.#engine?.dispose();
    this.#engine = null;
    this.#slot?.release();
    this.#slot = null;
  }

  #ensureEngine(): EngineSurfaceEngine {
    if (this.#engine) return this.#engine;
    if (this.#disposed) throw new Error("engine surface is disposed");
    const width = Math.max(1, this.host.clientWidth || this.#canvas.clientWidth);
    const height = Math.max(1, this.host.clientHeight || this.#canvas.clientHeight);
    this.#canvas.width = width;
    this.#canvas.height = height;
    const create = {
      doom: createDoomEngine,
      classicube: createClassicubeEngine,
      tuxracer: createTuxRacerEngine,
      gecko: createGeckoEngine,
    }[this.#state.kind];
    if (!create) throw new Error(`unsupported engine surface kind: ${this.#state.kind}`);
    // Synchronously, before the engine's first await: throws EngineBusyError
    // when another classic-glue engine holds the slot.
    const slot = holdsSlot(this.#state.kind) ? claimEngineSlot(this.#state.kind) : null;
    try {
      this.#engine = this.#create(create);
    } catch (error) {
      slot?.release();
      throw error;
    }
    this.#slot = slot;
    // A background tab can start its engine while parked.
    if (this.#state.parked) this.#engine.park?.();
    return this.#engine;
  }

  #create(create: typeof createDoomEngine): EngineSurfaceEngine {
    return create(this.#canvas, {
      onFrame: hostsEnabled()
        ? () => {
            if (!this.#disposed) invalidateHostedDescendant(this.#canvas);
          }
        : undefined,
      onStatus: (message) => this.callbacks.onStatus(message),
      onOverlay: (message) => {
        if (message == null) {
          this.#overlay.style.display = "none";
          this.#canvas.style.visibility = "visible";
          this.#syncSize();
          return;
        }
        this.#overlay.style.display = "grid";
        this.#overlay.textContent = message;
        if (this.#canvas.style.visibility !== "visible") {
          this.#canvas.style.visibility = "hidden";
        }
      },
      onLocation: (location, change) => this.callbacks.onLocation(location, change),
      onTitle: (title) => this.callbacks.onTitle(title),
      onNewWindow: (url) => this.callbacks.onNewWindow(url),
      controller: this.#state.controller,
    });
  }

  #applyParked(): void {
    this.host.style.display = this.#state.parked ? "none" : "";
    if (this.#state.parked) this.#engine?.park?.();
    else {
      this.#engine?.unpark?.();
      this.#syncSize();
    }
  }

  #syncSize(): void {
    if (!this.#engine || this.#state.parked || this.#disposed) return;
    const width = Math.max(1, Math.round(this.host.clientWidth));
    const height = Math.max(1, Math.round(this.host.clientHeight));
    if (width < 2 || height < 2) return;
    void this.#engine.resize(width, height).then(() => this.#fillHost());
  }

  #fillHost(): void {
    const wrap = this.#canvas.parentElement;
    if (wrap?.dataset.libxulGlwrap === "1") {
      wrap.style.position = "absolute";
      wrap.style.inset = "0";
      wrap.style.width = "100%";
      wrap.style.height = "100%";
      wrap.style.display = "block";
      wrap.style.lineHeight = "0";
    }
    this.#canvas.style.position = "absolute";
    this.#canvas.style.inset = "0";
    this.#canvas.style.width = "100%";
    this.#canvas.style.height = "100%";
    this.#canvas.style.display = "block";
  }
}
