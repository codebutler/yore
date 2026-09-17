// Renderer-neutral WebView message contract (#950).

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
