import type { WidgetId } from "../types.ts";
// Renderer-private native realization for the retained EngineSurface widget.

import { EngineBusyError } from "../../emscripten-slot.ts";
import { claimEngineSlot, type EngineSlotClaim } from "../../engine-slots.ts";
import {
  engineFactory,
  type EngineSurfaceEngine,
  type EngineFactory,
} from "../../engine-factories.ts";
import { hostsEnabled, invalidateHostedDescendant } from "./compositor.ts";
import type {
  EngineSurfaceAction,
  EngineSurfaceLocation,
  EngineSurfaceLocationChange,
  EngineSurfaceState,
} from "../engine-surface-contract.ts";

export interface EngineSurfaceCallbacks {
  readonly onOverlay: (message: string | null) => void;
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

export class EngineSurface {
  #state: EngineSurfaceState;
  #engine: EngineSurfaceEngine | null = null;
  #slot: EngineSlotClaim | null = null;
  /** The engine has completed a load (its slot then stays held until dispose). */
  #ran = false;
  #resizeFrame = 0;
  #disposed = false;
  readonly #canvas: HTMLCanvasElement;
  readonly #observer: ResizeObserver;

  constructor(
    private readonly host: HTMLElement,
    private readonly surfaceId: WidgetId,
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
      if (!(error instanceof EngineBusyError)) {
        this.#failed(error);
        return;
      }
      const name = engineFactory(this.#state.kind).label;
      this.callbacks.onOverlay(
        `Only one game engine can run at a time. Quit ${error.holderLabel} first.`,
      );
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
    if (this.#disposed) return;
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
    this.callbacks.onOverlay(display);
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
    const factory = engineFactory(this.#state.kind);
    const slot = factory.exclusive ? claimEngineSlot(factory.label) : null;
    try {
      this.#engine = this.#create(factory.create);
    } catch (error) {
      slot?.release();
      throw error;
    }
    this.#slot = slot;
    // A background tab can start its engine while parked.
    if (this.#state.parked) this.#engine.park?.();
    return this.#engine;
  }

  #create(create: EngineFactory["create"]): EngineSurfaceEngine {
    return create(this.#canvas, {
      surfaceId: this.surfaceId,
      onFrame: hostsEnabled()
        ? () => {
            if (!this.#disposed) invalidateHostedDescendant(this.#canvas);
          }
        : undefined,
      onStatus: (message) => this.callbacks.onStatus(message),
      onOverlay: (message) => {
        if (this.#disposed) return;
        this.callbacks.onOverlay(message);
        if (message == null) {
          this.#canvas.style.visibility = "visible";
          this.#syncSize();
        }
      },
      onLocation: (location, change) => this.callbacks.onLocation(location, change),
      onTitle: (title) => this.callbacks.onTitle(title),
      onNewWindow: (url) => this.callbacks.onNewWindow(url),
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
    void this.#engine.resize(width, height).then(
      () => {
        if (!this.#disposed) this.#fillHost();
      },
      (error: unknown) => this.#failed(error),
    );
  }

  #fillHost(): void {
    this.#canvas.style.position = "absolute";
    this.#canvas.style.inset = "0";
    this.#canvas.style.width = "100%";
    this.#canvas.style.height = "100%";
    this.#canvas.style.display = "block";
  }
}
