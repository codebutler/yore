// Retained player-only WASM-4 capability.
import { Widget } from "./widget.ts";
import type {
  Wasm4ConsoleAction,
  Wasm4ConsoleState,
} from "../../../platform/renderer/wasm4-console-contract.ts";
export type { Wasm4ConsoleState } from "../../../platform/renderer/wasm4-console-contract.ts";

/**
 * A WASM-4 cartridge player. File picking, catalogs and errors are the program's UI.
 *
 * @example
 * ```wren
 * import "gui/engines" for Wasm4Console
 * var console = Wasm4Console.new()
 * console.onState {|e| System.print(e.phase) }
 * ```
 *
 * @wren-control icon=wasm4 size=320x320 min=160x160 event=State
 * @wren-category Engines
 */
export class Wasm4Console extends Widget {
  /** An empty player. */
  constructor() {
    super("wasm4-console");
    this.grow().minW(0).minH(0).relative().clip();
  }
  #command(action: Wasm4ConsoleAction): this {
    if (this.lifecycle !== "mounted") {
      if (action.type === "open-cart") throw new Error("WASM-4 console is not mounted");
      return this;
    }
    const response = this.invokeRenderer({ type: "wasm4-console", id: this.id, action });
    if (response.type !== "none") throw new Error("renderer returned a WASM-4 console value");
    return this;
  }
  /** Runs cartridge bytes; diskName selects the cartridge's save disk. */
  openCart(bytes: Uint8Array, diskName: string): this {
    return this.#command({ type: "open-cart", bytes, diskName });
  }
  /** Stops the cartridge and releases its input listeners. */
  stop(): this {
    return this.#command({ type: "stop" });
  }
  /** The player is loading, playing, stopped, or failed. */
  /** Reports the player lifecycle.
   * @wren-design
   */
  onState(handler: (state: Wasm4ConsoleState) => void): this {
    return this.onWasm4StateEvent((event) => handler(event.state));
  }
}
