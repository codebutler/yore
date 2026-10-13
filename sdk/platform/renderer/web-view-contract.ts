// Renderer-neutral WebView contract (#950): its messages and its sandbox.

/** The closed structured-clone subset used by WebView. */
export type WebViewMessage =
  | undefined
  | null
  | boolean
  | number
  | string
  | ArrayBuffer
  | readonly WebViewMessage[]
  | { readonly [key: string]: WebViewMessage };

/** What a sandboxed page may do. Every permission is off unless given. */
export interface WebViewSandbox {
  /** The page may run scripts. */
  readonly scripts?: boolean;
  /** The page keeps its own origin, so it can read its own storage and its
   *  document can be reached (`postMessage`); off, it is a unique origin. */
  readonly sameOrigin?: boolean;
  /** The page may submit forms (reported through `onForm`). */
  readonly forms?: boolean;
}
