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
  /** The page may run scripts, in an origin of its own. */
  readonly scripts?: boolean;
  /** A page that runs no scripts has the desktop's origin, so its links are
   *  reported (`onLink`). With `scripts` it does nothing: a page that runs
   *  scripts always has an origin of its own. */
  readonly sameOrigin?: boolean;
  /** The page may submit forms (reported through `onForm`). */
  readonly forms?: boolean;
}
