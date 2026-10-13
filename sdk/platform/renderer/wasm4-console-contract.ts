// Player-only WASM-4 contract; the app owns launch and navigation UI.
/** The player lifecycle, including errors reported by the adapter. */
export interface Wasm4ConsoleState {
  /** Current lifecycle: "idle", "loading", "playing", or "error". */
  readonly phase: "idle" | "loading" | "playing" | "error";
  /** Explanation of the player state, or null when none is provided. */
  readonly message?: string;
}
export type Wasm4ConsoleAction =
  | { readonly type: "open-cart"; readonly bytes: Uint8Array; readonly diskName: string }
  | { readonly type: "stop" };
