// App-owned WASM-4 player. The renderer owns its native surface.
import { Widget } from "../../sdk/gui/toolkit.ts";

type Wasm4ConsoleAction =
  | { readonly type: "open-cart"; readonly bytes: Uint8Array; readonly diskName: string }
  | { readonly type: "stop" };

interface Wasm4ConsoleState {
  readonly phase: "idle" | "loading" | "playing" | "error";
  readonly message?: string;
}

/**
 * A WASM-4 cartridge player. File picking, catalogs and errors are the program's UI.
 *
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
  /** Reports whether the cartridge is loading, playing, stopped, or failed. */
  onState(handler: (state: Wasm4ConsoleState) => void): this {
    return this.onWasm4StateEvent((event) => handler(event.state));
  }
}
