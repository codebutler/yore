// Retained WASM-4 console. The renderer privately owns the vendored launcher
// and player; app code exchanges only cart bytes and semantic requests.

import { Widget } from "./widget.ts";

/**
 * A WASM-4 fantasy console: its cartridge launcher, then the game. Give it a
 * cart's bytes with `openCart`; its launcher's Open button asks with
 * `onOpenFileRequested`.
 *
 * @example
 * ```wren
 * import "gui/engines" for Wasm4Console
 * var console = Wasm4Console.new()
 * console.onOpenFileRequested {|e| System.print("pick a .wasm cart") }
 * ```
 *
 * @wren-control icon=wasm4 size=320x320 min=160x160 event=OpenFileRequested
 * @wren-category Engines
 */
export class Wasm4Console extends Widget {
  /** The console, showing its launcher. */
  constructor() {
    super("wasm4-console");
    this.grow().minW(0).minH(0).relative().clip();
  }

  /** Runs a cartridge (a `.wasm` file's bytes); `diskName` is its save disk's name. */
  openCart(bytes: Uint8Array, diskName: string): this {
    if (this.lifecycle !== "mounted") throw new Error("WASM-4 console is not mounted");
    const response = this.invokeRenderer({
      type: "wasm4-console",
      id: this.id,
      action: { type: "open-cart", bytes, diskName },
    });
    if (response.type !== "none") throw new Error("renderer returned a WASM-4 console value");
    return this;
  }

  /** Shows an error in the launcher. */
  showError(message: string): this {
    if (this.lifecycle !== "mounted") return this;
    const response = this.invokeRenderer({
      type: "wasm4-console",
      id: this.id,
      action: { type: "show-error", message },
    });
    if (response.type !== "none") throw new Error("renderer returned a WASM-4 console value");
    return this;
  }

  /**
   * The launcher's Open button was pressed: pick a cart and `openCart` it.
   *
   * @wren-design
   */
  onOpenFileRequested(handler: () => void): this {
    return this.onWasm4OpenFileEvent(() => handler());
  }
}
