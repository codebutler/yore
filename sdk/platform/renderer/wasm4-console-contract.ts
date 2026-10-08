// Player-only WASM-4 contract; the app owns launch and navigation UI.
/** The player lifecycle, including errors reported by the adapter. */
export interface Wasm4ConsoleState {
  readonly phase: "idle" | "loading" | "playing" | "error";
  readonly message?: string;
}
export type Wasm4ConsoleAction =
  | { readonly type: "open-cart"; readonly bytes: Uint8Array; readonly diskName: string }
  | { readonly type: "stop" };
