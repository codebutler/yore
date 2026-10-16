import type { WidgetId } from "./renderer/types.ts";
// Private main-thread engine factories. Only composition roots register adapters;
// renderer and toolkit code do not know the engines available on a host.
import type {
  EngineSurfaceLoad,
  EngineSurfaceLocation,
  EngineSurfaceLocationChange,
} from "./renderer/engine-surface-contract.ts";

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
  readonly surfaceId: WidgetId;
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
  /** Settles only after the runtime has stopped using process-wide resources. */
  dispose(): void | Promise<void>;
}

export interface EngineFactory {
  readonly label: string;
  readonly exclusive?: boolean;
  readonly create: (
    canvas: HTMLCanvasElement,
    handlers: EngineSurfaceHandlers,
  ) => EngineSurfaceEngine;
}
const factories = new Map<string, EngineFactory>();
export function registerEngineFactory(id: string, factory: EngineFactory): () => void {
  if (factories.has(id)) throw new Error(`Engine factory already registered: ${id}`);
  factories.set(id, factory);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    factories.delete(id);
  };
}
export function engineFactory(id: string): EngineFactory {
  const factory = factories.get(id);
  if (!factory) throw new Error(`Engine unavailable: ${id || "no engine selected"}`);
  return factory;
}
