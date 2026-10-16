// The Flash app's player: a Canvas running a Flash session (sdk/lib/flash.ts:
// the Ruffle core in its own worker), one session per movie.
import { Box, Canvas, hexColor as hex } from "../../sdk/gui/toolkit.ts";
import { startFlash, type FlashSession } from "../../sdk/lib/flash.ts";

export interface FlashConsoleState {
  readonly name: string | null;
  readonly started: boolean;
  readonly error?: string;
}

/**
 * A Flash movie player. Give it a `.swf` file's bytes with `loadMovie`.
 * Catalogs, file picking and navigation are composed by the program.
 */
export class FlashConsole extends Box {
  #screen: Canvas | null = null;
  #session: FlashSession | null = null;
  #starting: AbortController | null = null;
  readonly #statusHandlers = new Set<(message: string) => void>();
  readonly #stateHandlers = new Set<(state: FlashConsoleState) => void>();

  /** An empty player. */
  constructor() {
    super();
    this.grow().minW(0).minH(0).relative().clip().background(hex("#000000"));
    this.onResize((sample) => {
      if (sample.id === this.id) this.#screen?.w(sample.width).h(sample.height);
    });
    this.own(() => this.#end());
  }

  #report(state: FlashConsoleState, status: string): void {
    for (const handler of this.#stateHandlers) handler(state);
    for (const handler of this.#statusHandlers) handler(status);
  }

  #end(): void {
    this.#starting?.abort();
    this.#starting = null;
    void this.#session?.dispose();
    this.#session = null;
    if (this.#screen) {
      this.remove(this.#screen);
      this.#screen.dispose();
      this.#screen = null;
    }
  }

  /** Plays a movie (a `.swf` file's bytes) called `name`. */
  loadMovie(bytes: Uint8Array, name: string): this {
    if (this.lifecycle !== "mounted") throw new Error("Flash console is not mounted");
    this.#end();
    // A canvas is a replaced element: it follows the player's measured box.
    const box = this.measureLayout();
    const screen = new Canvas()
      .absolute()
      .inset(0)
      .w(box.width)
      .h(box.height)
      .opaque()
      .tabIndex(0)
      .capturesInput()
      .keepFocused()
      .noOutline();
    this.#screen = screen;
    this.child(screen);
    const starting = new AbortController();
    this.#starting = starting;
    this.#report({ name, started: false }, `Loading ${name}…`);
    startFlash(screen, {
      swf: bytes,
      name,
      signal: starting.signal,
      onFailure: (message) => {
        if (this.#screen === screen)
          this.#report({ name, started: false, error: message }, message);
      },
    }).then(
      (session) => {
        if (starting.signal.aborted) return void session.dispose();
        this.#starting = null;
        this.#session = session;
        this.#report({ name, started: true }, name);
      },
      (error: unknown) => {
        if (starting.signal.aborted) return;
        this.#starting = null;
        const message = `Ruffle couldn’t play “${name}”: ${error instanceof Error ? error.message : String(error)}`;
        this.#report({ name, started: false, error: message }, message);
      },
    );
    return this;
  }

  /** Stops the movie and releases its player. */
  stop(): this {
    this.#end();
    this.#report({ name: null, started: false }, "No movie loaded");
    return this;
  }

  /** Starts the movie over. */
  rewind(): this {
    this.#session?.rewind();
    return this;
  }

  /** Plays the movie. */
  play(): this {
    this.#session?.play();
    return this;
  }

  /** Pauses the movie. */
  pause(): this {
    this.#session?.pause();
    return this;
  }

  /** The player reports what it is doing. */
  onStatus(handler: (message: string) => void): this {
    this.#statusHandlers.add(handler);
    return this;
  }

  /** Reports the player lifecycle. */
  onState(handler: (state: FlashConsoleState) => void): this {
    this.#stateHandlers.add(handler);
    return this;
  }
}
