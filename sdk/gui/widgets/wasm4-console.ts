// Retained WASM-4 console. The renderer privately owns the vendored launcher
// and player; app code exchanges only cart bytes and semantic requests.

import { RWidget } from "./widget.ts";

export class RWasm4Console extends RWidget {
  constructor() {
    super("wasm4-console");
    this.grow().minW(0).minH(0).relative().clip();
  }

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

  onOpenFileRequested(handler: () => void): this {
    return this.onWasm4OpenFileEvent(() => handler());
  }
}
