// Engine lifecycle independent of the surface that presents its frames.
// A host resolves a kind to a factory bound to its own drawing resources.
import { EngineBusyError } from "./emscripten-slot.ts";
import { claimEngineSlot, type EngineSlotClaim } from "./engine-slots.ts";
import type { EngineSurfaceEngine, EngineSurfaceHandlers } from "./engine-factories.ts";
import type {
  EngineSurfaceAction,
  EngineSurfaceState,
} from "./renderer/engine-surface-contract.ts";

export interface EngineSessionFactory {
  readonly label: string;
  readonly exclusive?: boolean;
  create(handlers: EngineSurfaceHandlers): EngineSurfaceEngine;
}

export class EngineSession {
  #state: EngineSurfaceState;
  #engine: EngineSurfaceEngine | null = null;
  #slot: EngineSlotClaim | null = null;
  #ran = false;
  #disposed = false;
  #closing: Promise<void> | null = null;
  #commands: Promise<void> = Promise.resolve();
  #stopCommands!: () => void;
  #stoppedCommands = new Promise<void>((resolve) => {
    this.#stopCommands = resolve;
  });

  constructor(
    state: EngineSurfaceState,
    private readonly resolve: (kind: string) => EngineSessionFactory,
    private readonly handlers: EngineSurfaceHandlers,
    private readonly onBusy: (engine: string, holder: string) => void,
  ) {
    this.#state = state;
  }

  update(state: EngineSurfaceState): void {
    if (state.kind !== this.#state.kind && (this.#engine || this.#closing))
      throw new Error("an engine-surface kind cannot change once its engine has started");
    const parkedChanged = state.parked !== this.#state.parked;
    this.#state = state;
    if (!parkedChanged) return;
    if (state.parked) this.#engine?.park?.();
    else this.#engine?.unpark?.();
  }

  command(action: EngineSurfaceAction): Promise<void> {
    if (this.#disposed) return Promise.resolve();
    const next = Promise.race([
      this.#commands.then(() => this.#command(action)),
      this.#stoppedCommands,
    ]);
    this.#commands = next.catch(() => undefined);
    return next;
  }

  async #command(action: EngineSurfaceAction): Promise<void> {
    if (this.#closing) await this.#closing;
    if (this.#disposed) return;
    let engine: EngineSurfaceEngine;
    try {
      engine = this.#ensureEngine();
    } catch (error) {
      if (error instanceof EngineBusyError) {
        const name = this.resolve(this.#state.kind).label;
        this.handlers.onOverlay(
          `Only one game engine can run at a time. Quit ${error.holderLabel} first.`,
        );
        this.onBusy(name, error.holderLabel);
        this.handlers.onStatus("Idle");
      } else this.#failed(error);
      return;
    }
    try {
      switch (action.type) {
        case "load":
          await engine.load(action.options);
          break;
        case "reload":
          await engine.reload();
          break;
        case "back":
          await engine.back?.();
          break;
        case "forward":
          await engine.forward?.();
          break;
      }
      if (!this.#disposed && this.#engine === engine) this.#ran = true;
    } catch (error) {
      if (this.#disposed || this.#engine !== engine) return;
      if (!this.#ran) await this.#retireEngine();
      if (!this.#disposed) this.#failed(error);
    }
  }

  async resize(width: number, height: number): Promise<void> {
    const engine = this.#engine;
    if (!engine || this.#disposed || this.#state.parked) return;
    try {
      await engine.resize(width, height);
    } catch (error) {
      if (!this.#disposed && this.#engine === engine) this.#failed(error);
    }
  }

  dispose(): Promise<void> {
    if (this.#disposed) return this.#closing ?? Promise.resolve();
    this.#disposed = true;
    this.#stopCommands();
    return this.#retireEngine();
  }

  #ensureEngine(): EngineSurfaceEngine {
    if (this.#engine) return this.#engine;
    const factory = this.resolve(this.#state.kind);
    const slot = factory.exclusive ? claimEngineSlot(factory.label) : null;
    let engine: EngineSurfaceEngine;
    try {
      engine = factory.create(this.handlers);
    } catch (error) {
      slot?.release();
      throw error;
    }
    this.#engine = engine;
    this.#slot = slot;
    if (this.#state.parked) {
      try {
        engine.park?.();
      } catch (error) {
        void this.#retireEngine().catch((retirementError: unknown) =>
          this.#failed(retirementError),
        );
        throw error;
      }
    }
    return engine;
  }

  #retireEngine(): Promise<void> {
    if (this.#closing) return this.#closing;
    const engine = this.#engine;
    const slot = this.#slot;
    this.#engine = null;
    this.#slot = null;
    this.#ran = false;
    const closing = Promise.resolve()
      .then(() => engine?.dispose())
      .finally(() => slot?.release())
      .then(() => undefined);
    this.#closing = closing;
    const clearClosing = () => {
      if (this.#closing === closing) this.#closing = null;
    };
    void closing.then(clearClosing, clearClosing);
    return closing;
  }

  #failed(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    const display = `Error: ${message || "Engine operation failed"}`;
    this.handlers.onOverlay(display);
    this.handlers.onStatus(display);
  }
}
