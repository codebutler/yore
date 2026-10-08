// Player-only Flash contract. Native frames and Ruffle stay in the adapter.

/** What a Flash player is showing. */
export interface FlashConsoleState {
  /** The movie's name; null while stopped. */
  readonly name: string | null;
  /** The movie has started playing. */
  readonly started: boolean;
  /** The player failed to load the movie. */
  readonly error?: string;
}

export type FlashConsoleAction =
  | { readonly type: "load-movie"; readonly bytes: Uint8Array; readonly name: string }
  | { readonly type: "stop" }
  | { readonly type: "rewind" }
  | { readonly type: "play" }
  | { readonly type: "pause" };
