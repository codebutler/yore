// Retained Flash catalog and movie console. The renderer privately owns the
// native launcher, iframe, and Ruffle runtime.

import type {
  FlashConsoleAction,
  FlashConsoleState,
} from "../../../platform/renderer/flash-console-contract.ts";
import { Widget } from "./widget.ts";

export type { FlashConsoleState } from "../../../platform/renderer/flash-console-contract.ts";

export class FlashConsole extends Widget {
  constructor() {
    super("flash-console");
    this.grow().minW(0).minH(0).relative().clip();
  }

  #command(action: FlashConsoleAction): this {
    if (this.lifecycle !== "mounted") {
      if (action.type === "load-movie") throw new Error("Flash console is not mounted");
      return this;
    }
    const response = this.invokeRenderer({ type: "flash-console", id: this.id, action });
    if (response.type !== "none") throw new Error("renderer returned a Flash console value");
    return this;
  }

  loadMovie(bytes: Uint8Array, name: string): this {
    return this.#command({ type: "load-movie", bytes, name });
  }

  backToCatalog(): this {
    return this.#command({ type: "back-to-catalog" });
  }

  rewind(): this {
    return this.#command({ type: "rewind" });
  }

  play(): this {
    return this.#command({ type: "play" });
  }

  pause(): this {
    return this.#command({ type: "pause" });
  }

  onOpenFileRequested(handler: () => void): this {
    return this.onFlashOpenFileEvent(() => handler());
  }

  onStatus(handler: (message: string) => void): this {
    return this.onFlashStatusEvent((event) => handler(event.message));
  }

  onState(handler: (state: FlashConsoleState) => void): this {
    return this.onFlashStateEvent((event) => handler(event.state));
  }
}
