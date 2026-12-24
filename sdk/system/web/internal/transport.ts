// Remote net-web KV storage & request-log transports installed inside an
// isolated app worker realm (#2703).

import type { WebReqPayload, WebResp } from "../protocol.ts";
import type { RequestEntry } from "../request-log.ts";

export interface WebStorageWorkerTransport {
  kvGet(key: string): Promise<unknown>;
  kvSet(key: string, value: unknown): Promise<void>;
  kvKeep(writes: readonly (readonly [string, unknown])[]): Promise<void>;
  kvDelete(key: string): Promise<void>;
  kvClear(): Promise<void>;
  kvSnapshot(): Promise<Record<string, unknown>>;
  kvVersions(key: string): Promise<Array<{ ts: number; value: unknown }>>;
  kvVersionedKeys(): Promise<string[]>;
  kvRestore(key: string, value: unknown): Promise<void>;
  kvDeleteVersions(key: string): Promise<void>;
}

export interface WebRequestLogWorkerTransport {
  getLog(): RequestEntry[];
  getStats(): { total: number; last: RequestEntry | null; peerCount: number };
  clearLog(): void;
  subscribe(fn: (entry: RequestEntry | null) => void): () => boolean;
}

/** The process that serves the user's site, where another one does. */
export interface WebSiteTransport {
  /** This computer's own request of its site. */
  serve(payload: WebReqPayload | null | undefined): Promise<WebResp>;
}

let siteTransport: WebSiteTransport | null = null;
let storageTransport: WebStorageWorkerTransport | null = null;
let requestLogTransport: WebRequestLogWorkerTransport | null = null;

export function setWebSiteTransport(next: WebSiteTransport): () => void {
  siteTransport = next;
  return () => {
    if (siteTransport === next) siteTransport = null;
  };
}

export function webSiteTransport(): WebSiteTransport | null {
  return siteTransport;
}

export function setWebStorageWorkerTransport(next: WebStorageWorkerTransport): () => void {
  storageTransport = next;
  return () => {
    if (storageTransport === next) storageTransport = null;
  };
}

export function webStorageWorkerTransport(): WebStorageWorkerTransport | null {
  return storageTransport;
}

export function setWebRequestLogWorkerTransport(next: WebRequestLogWorkerTransport): () => void {
  requestLogTransport = next;
  return () => {
    if (requestLogTransport === next) requestLogTransport = null;
  };
}

export function webRequestLogWorkerTransport(): WebRequestLogWorkerTransport | null {
  return requestLogTransport;
}
