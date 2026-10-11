// App-owned Flash player. The renderer privately owns its iframe and Ruffle runtime.
import { Widget } from "../../sdk/gui/toolkit.ts";

type FlashConsoleAction =
  | { readonly type: "load-movie"; readonly bytes: Uint8Array; readonly name: string }
  | { readonly type: "stop" }
  | { readonly type: "rewind" }
  | { readonly type: "play" }
  | { readonly type: "pause" };

export interface FlashConsoleState {
  readonly name: string | null;
  readonly started: boolean;
  readonly error?: string;
}

/**
 * A Flash movie player. Give it a `.swf` file's bytes with `loadMovie`.
 * Catalogs, file picking and navigation are composed by the program.
 *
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

  /** Reports the player lifecycle. */
  onState(handler: (state: FlashConsoleState) => void): this {
    return this.onFlashStateEvent((event) => handler(event.state));
  }
}
