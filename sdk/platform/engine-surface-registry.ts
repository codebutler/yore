// Injection registry for retained engine surfaces. The app owns the engine
// service registration; the renderer owns every native node and engine
// instance created from it.

import type {
  EngineSurfaceId,
  EngineSurfaceLoad,
  EngineSurfaceLocation,
  EngineSurfaceLocationChange,
} from "./renderer/engine-surface-contract.ts";

export interface EngineSurfaceHandlers {
  readonly onStatus: (message: string) => void;
  readonly onOverlay: (message: string | null) => void;
  readonly onLocation: (
    location: EngineSurfaceLocation,
    change: EngineSurfaceLocationChange,
  ) => void;
  readonly onTitle: (title: string) => void;
  readonly onNewWindow: (url: string) => void;
  readonly parent?: unknown;
}

export interface EngineSurfaceEngine {
  load(options: EngineSurfaceLoad): Promise<void>;
  reload(): Promise<void>;
  back?: () => Promise<void>;
  forward?: () => Promise<void>;
  resize(width: number, height: number): Promise<void>;
  dispose(): void;
}

interface RegisteredEngineSurface {
  readonly create: (surface: unknown, handlers: EngineSurfaceHandlers) => EngineSurfaceEngine;
}

export interface EngineSurfaceRegistration {
  readonly id: EngineSurfaceId;
  dispose(): void;
}

let sequence = 0;
const registrations = new Map<EngineSurfaceId, RegisteredEngineSurface>();

export function registerEngineSurface<TSurface>(options: {
  readonly create: (surface: TSurface, handlers: EngineSurfaceHandlers) => EngineSurfaceEngine;
  readonly parent?: unknown;
}): EngineSurfaceRegistration {
  const id = `engine-surface-${++sequence}` as EngineSurfaceId;
  registrations.set(id, {
    create: (surface, handlers) =>
      options.create(surface as TSurface, { ...handlers, parent: options.parent }),
  });
  let disposed = false;
  return {
    id,
    dispose() {
      if (disposed) return;
      disposed = true;
      registrations.delete(id);
    },
  };
}

export function engineSurfaceRegistration(id: EngineSurfaceId): RegisteredEngineSurface {
  const registration = registrations.get(id);
  if (!registration) throw new Error(`unknown or disposed engine surface: ${id}`);
  return registration;
}
