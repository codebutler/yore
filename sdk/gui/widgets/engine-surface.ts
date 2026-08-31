// Retained injected-engine canvas. Native canvas, overlay, resize, and engine
// lifetime are owned by the renderer-private capability.

import type {
  EngineSurfaceAction,
  EngineSurfaceId,
  EngineSurfaceLoad,
  EngineSurfaceLocation,
  EngineSurfaceLocationChange,
  EngineSurfaceState,
} from "../../platform/renderer/types.ts";
import { RWidget } from "./widget.ts";

export class REngineSurface extends RWidget {
  #state: EngineSurfaceState;

  constructor(registration: EngineSurfaceId) {
    super("engine-surface");
    this.#state = { registration, parked: false };
    this.content({ engineSurface: this.#state });
    this.grow().minW(0).minH(0).relative().clip();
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

  load(options: EngineSurfaceLoad): this {
    return this.#write({ type: "load", options });
  }

  reload(): this {
    return this.#write({ type: "reload" });
  }

  back(): this {
    return this.#write({ type: "back" });
  }

  forward(): this {
    return this.#write({ type: "forward" });
  }

  park(): this {
    return this.#setState({ parked: true });
  }

  unpark(): this {
    return this.#setState({ parked: false });
  }

  onStatus(handler: (message: string) => void): this {
    return this.onEngineSurfaceStatusEvent((event) => handler(event.message));
  }

  onLocation(
    handler: (location: EngineSurfaceLocation, change: EngineSurfaceLocationChange) => void,
  ): this {
    return this.onEngineSurfaceLocationEvent((event) => handler(event.location, event.change));
  }

  onTitle(handler: (title: string) => void): this {
    return this.onEngineSurfaceTitleEvent((event) => handler(event.title));
  }

  onNewWindow(handler: (url: string) => void): this {
    return this.onEngineSurfaceNewWindowEvent((event) => handler(event.url));
  }
}
