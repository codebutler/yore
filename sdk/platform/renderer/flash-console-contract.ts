// Closed renderer contract for the retained Flash console. Native catalog
// nodes, iframe handles, and Ruffle instances never cross this boundary.

/** What a Flash player is showing. */
export interface FlashConsoleState {
  /** The movie's name; null while the catalog shows. */
  readonly name: string | null;
  /** The movie has started playing. */
  readonly started: boolean;
}

export type FlashConsoleAction =
  | { readonly type: "load-movie"; readonly bytes: Uint8Array; readonly name: string }
  | { readonly type: "back-to-catalog" }
  | { readonly type: "rewind" }
  | { readonly type: "play" }
  | { readonly type: "pause" };
