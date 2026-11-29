import type { Window } from "../../sdk/gui/internal/widgets/window.ts";
import type { WindowFrameIntent } from "../../sdk/platform/renderer/window-frame-contract.ts";
import { windowSystem } from "../../sdk/gui/internal/window-system.ts";

/** Isolated host policy. Closing hides the retained application; disposal is explicit. */
export class SingleWindowPolicy {
  #disposed = false;
  readonly #unsubscribe: () => void;

  constructor(
    readonly window: Window,
    readonly record: (intent: WindowFrameIntent) => void = () => {},
  ) {
    this.#unsubscribe = windowSystem(window).onFrameEvent((event) => {
      if (event.type !== "intent") return;
      const intent = event.intent;
      this.record(intent);
      switch (intent.type) {
        case "close":
          if (window.canClose()) {
            this.#applyAndSync({
              closed: true,
              minimized: false,
              visible: false,
              active: false,
            });
          }
          break;
        case "minimize":
          if (window.canMinimize()) {
            this.#applyAndSync({
              closed: false,
              minimized: true,
              visible: false,
              active: false,
            });
          }
          break;
        case "collapse":
          windowSystem(window).toggleCollapse();
          break;
        case "activate":
          if (
            !windowSystem(window).frameState().closed &&
            !windowSystem(window).frameState().minimized
          )
            this.setActive(true);
          break;
        case "key-handler-changed":
          break;
        default:
          throw new Error(`Isolated window policy does not support ${intent.type}`);
      }
    });
  }

  get state(): { closed: boolean; minimized: boolean } {
    const state = windowSystem(this.window).frameState();
    return { closed: state.closed, minimized: state.minimized };
  }

  /** Restore the window's keyboard routing when its last overlay closes. */
  restoreInputLead(): void {
    if (this.#disposed) return;
    const system = windowSystem(this.window);
    const state = system.frameState();
    system.selectInputLead(
      state.active && state.visible && !state.minimized && !state.closed && !state.offDesktop,
    );
  }

  #applyAndSync(patch: Parameters<Window["applyFrameState"]>[0]): void {
    const transition = windowSystem(this.window).applyFrameState(patch);
    if (transition.current()) this.restoreInputLead();
  }

  /** Keep host window activation and shared keyboard lead selection together. */
  setActive(active: boolean): void {
    if (this.#disposed) throw new Error("Window policy is disposed");
    this.#applyAndSync({ active });
  }

  restore(): void {
    if (this.#disposed) throw new Error("Window policy is disposed");
    this.#applyAndSync({ closed: false, minimized: false, visible: true, active: true });
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#unsubscribe();
  }
}
