// Closed renderer contract for the retained Flash console. Native catalog
// nodes, iframe handles, and Ruffle instances never cross this boundary.

export interface FlashConsoleState {
  readonly name: string | null;
  readonly started: boolean;
}

export type FlashConsoleAction =
  | { readonly type: "load-movie"; readonly bytes: Uint8Array; readonly name: string }
  | { readonly type: "back-to-catalog" }
  | { readonly type: "rewind" }
  | { readonly type: "play" }
  | { readonly type: "pause" };
