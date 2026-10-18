// The web service asks the selected host to prepare and serve document chrome.
// Parsing HTML and loading packaged fonts belong to that host, not the shared
// HTTP routing code.

export interface WebAssetResponse {
  readonly status: number;
  readonly headers?: Record<string, string>;
  readonly body: string | Uint8Array;
}

export interface WebDocumentHost {
  prepare(html: string): string | Promise<string>;
  rewriteLinks(html: string): string | Promise<string>;
  serveAsset(path: string, method: string): Promise<WebAssetResponse>;
}

let current: WebDocumentHost | null = null;

export function bindWebDocumentHost(host: WebDocumentHost): () => void {
  if (current) throw new Error("Web document host is already bound");
  current = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (current === host) current = null;
  };
}

export function webDocumentHost(): WebDocumentHost {
  if (!current) throw new Error("Web document host is not bound");
  return current;
}
