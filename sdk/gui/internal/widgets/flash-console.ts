// Retained Flash movie player. The renderer privately owns its iframe
// and Ruffle runtime; programs compose their own catalog and controls.

import type {
  FlashConsoleAction,
  FlashConsoleState,
} from "../../../platform/renderer/flash-console-contract.ts";
import { Widget } from "./widget.ts";

export type { FlashConsoleState } from "../../../platform/renderer/flash-console-contract.ts";

/**
 * A Flash movie player. Give it a `.swf` file's bytes with `loadMovie`.
 * Catalogs, file picking and navigation are composed by the program.
 *
 * @example
 * ```wren
 * import "gui/engines" for FlashConsole
 * var flash = FlashConsole.new()
 * flash.onState {|e| System.print(e.name) }
 * ```
 *
 * @wren-control icon=zap size=400x300 min=160x120 event=State
 * @wren-category Engines
 */
export class FlashConsole extends Widget {
  /** An empty player. */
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

  /** Plays a movie (a `.swf` file's bytes) called `name`. */
  loadMovie(bytes: Uint8Array, name: string): this {
    return this.#command({ type: "load-movie", bytes, name });
  }

  /** Stops the movie and releases its player. */
  stop(): this {
    return this.#command({ type: "stop" });
  }

  /** Starts the movie over. */
  rewind(): this {
    return this.#command({ type: "rewind" });
  }

  /** Plays the movie. */
  play(): this {
    return this.#command({ type: "play" });
  }

  /** Pauses the movie. */
  pause(): this {
    return this.#command({ type: "pause" });
  }

  /** The player reports what it is doing. */
  onStatus(handler: (message: string) => void): this {
    return this.onFlashStatusEvent((event) => handler(event.message));
  }

  /** The player opened a movie, started it, or stopped. */
  /** Reports the player lifecycle.
   * @wren-design
   */
  onState(handler: (state: FlashConsoleState) => void): this {
    return this.onFlashStateEvent((event) => handler(event.state));
  }
}
