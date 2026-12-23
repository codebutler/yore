// Optional worker-side transport for sdk/system/urls.ts (#2703).
// Routes `dispatchUrl`, `openWebUrl` and `openLinkUrl` through main's app registry so worker
// apps can open scheme URLs without directly calling `loadAppModule` on another app.

export interface UrlsWorkerTransport {
  dispatchUrl(raw: string): Promise<boolean>;
  openWebUrl(raw: string): Promise<boolean>;
  openLinkUrl(href: string): Promise<boolean>;
}

let transport: UrlsWorkerTransport | null = null;

export function setUrlsWorkerTransport(next: UrlsWorkerTransport | null): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function urlsWorkerTransport(): UrlsWorkerTransport | null {
  return transport;
}
