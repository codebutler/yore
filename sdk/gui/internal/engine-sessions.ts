// Engines that run on an ordinary Canvas. The composition root registers a
// session factory per engine identity; an EngineSurface of that identity then
// composes a Canvas and starts the session in it, so the engine draws on every
// renderer and host through the shared worker-canvas path. Identities with no
// session still use the renderer's engine-surface capability.
import type { EngineSurfaceLoad } from "../../platform/renderer/engine-surface-contract.ts";
import type { Canvas } from "./widgets/canvas.ts";

/** What a running engine reports to its surface. */
export interface EngineSessionEvents {
  /** "Loading…", "Ready", "Error: …". */
  status(message: string): void;
  /** The engine's page or window title changed. */
  title(title: string): void;
}

/** Where a session draws besides its canvas. */
export interface EngineSessionStage {
  /** A transparent canvas over the engine's (a HUD drawn apart from the
   *  game's picture): the surface's size, and never the input target. */
  layer(): Canvas;
}

/** A running engine. */
export interface EngineSession {
  /** Stops the engine and releases everything it holds. */
  dispose(): Promise<void>;
  /** Starts the current content again, where the engine supports it. */
  reload?(): void;
}

/** Starts one engine identity in a Canvas. */
export interface EngineSessionFactory {
  /** The engine's name for people ("DOOM"). */
  readonly label: string;
  /** Starts the engine; resolves once it is showing content. */
  start(
    canvas: Canvas,
    load: EngineSurfaceLoad,
    events: EngineSessionEvents,
    signal: AbortSignal,
    stage: EngineSessionStage,
  ): Promise<EngineSession>;
}

const factories = new Map<string, EngineSessionFactory>();

/** Register `kind`'s session factory (the shell does, once per engine). */
export function provideEngineSession(kind: string, factory: EngineSessionFactory): () => void {
  if (!kind) throw new Error("engine session: identity required");
  if (factories.has(kind)) throw new Error(`engine session: ${kind} is already registered`);
  factories.set(kind, factory);
  return () => {
    if (factories.get(kind) === factory) factories.delete(kind);
  };
}

/** The session factory for `kind`, when the engine runs on a Canvas. */
export function engineSessionFactory(kind: string): EngineSessionFactory | undefined {
  return factories.get(kind);
}
