// Closed renderer contract for the retained WASM-4 console. Native elements,
// custom-element instances, and browser globals stay behind the renderer.

export type Wasm4ConsoleAction =
  | {
      readonly type: "open-cart";
      readonly bytes: Uint8Array;
      readonly diskName: string;
    }
  | { readonly type: "show-error"; readonly message: string };
