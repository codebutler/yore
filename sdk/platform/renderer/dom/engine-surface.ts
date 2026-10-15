import type { WidgetId } from "../types.ts";
// Renderer-private native realization for the retained EngineSurface widget.

import { engineFactory, type EngineSurfaceHandlers } from "../../engine-factories.ts";
import { EngineSession } from "../../engine-session.ts";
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
  readonly #session: EngineSession;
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
    this.#session = new EngineSession(
      state,
      (kind) => {
        const factory = engineFactory(kind);
        return {
          label: factory.label,
          exclusive: factory.exclusive,
          create: (handlers) => {
            canvas.width = Math.max(1, host.clientWidth || canvas.clientWidth);
            canvas.height = Math.max(1, host.clientHeight || canvas.clientHeight);
            return factory.create(canvas, handlers);
          },
        };
      },
      this.#handlers(),
      (engine, holder) => this.callbacks.onBusy(engine, holder),
    );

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
    const parkedChanged = state.parked !== this.#state.parked;
    this.#session.update(state);
    this.#state = state;
    if (parkedChanged) this.#applyParked();
  }

  command(action: EngineSurfaceAction): void {
    void this.#session.command(action).catch((error: unknown) => this.#failed(error));
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#resizeFrame) cancelAnimationFrame(this.#resizeFrame);
    this.#observer.disconnect();
    void this.#session
      .dispose()
      .catch((error: unknown) => console.error("[engine-surface] teardown failed", error));
  }

  #handlers(): EngineSurfaceHandlers {
    return {
      surfaceId: this.surfaceId,
      onFrame: hostsEnabled()
        ? () => {
            if (!this.#disposed) invalidateHostedDescendant(this.#canvas);
          }
        : undefined,
      onStatus: (message) => {
        if (!this.#disposed) this.callbacks.onStatus(message);
      },
      onOverlay: (message) => {
        if (this.#disposed) return;
        this.callbacks.onOverlay(message);
        if (message == null) {
          this.#canvas.style.visibility = "visible";
          this.#syncSize();
        }
      },
      onLocation: (location, change) => {
        if (!this.#disposed) this.callbacks.onLocation(location, change);
      },
      onTitle: (title) => {
        if (!this.#disposed) this.callbacks.onTitle(title);
      },
      onNewWindow: (url) => {
        if (!this.#disposed) this.callbacks.onNewWindow(url);
      },
    };
  }

  #applyParked(): void {
    this.host.style.display = this.#state.parked ? "none" : "";
    if (!this.#state.parked) this.#syncSize();
  }

  #syncSize(): void {
    if (this.#state.parked || this.#disposed) return;
    const width = Math.max(1, Math.round(this.host.clientWidth));
    const height = Math.max(1, Math.round(this.host.clientHeight));
    if (width < 2 || height < 2) return;
    void this.#session.resize(width, height).then(
      () => {
        if (!this.#disposed) this.#fillHost();
      },
      (error: unknown) => this.#failed(error),
    );
  }

  #failed(error: unknown): void {
    if (this.#disposed) return;
    const message = error instanceof Error ? error.message : String(error);
    const display = `Error: ${message || "Engine operation failed"}`;
    this.callbacks.onOverlay(display);
    this.callbacks.onStatus(display);
  }

  #fillHost(): void {
    this.#canvas.style.position = "absolute";
    this.#canvas.style.inset = "0";
    this.#canvas.style.width = "100%";
    this.#canvas.style.height = "100%";
    this.#canvas.style.display = "block";
  }
}
