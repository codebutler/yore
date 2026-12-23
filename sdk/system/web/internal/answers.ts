// What a yore:// page or a file of this computer answers a request with, for
// whatever carries it: the HTTP gateway (proxy.ts, Gecko and guests) or a web
// engine that asks for the address itself (sdk/lib/webkit/addresses.ts).
// Leaf module (bun-safe): the parts that touch files load when one is asked for.
import type { WebAssetResponse } from "../../../platform/web-document-host.ts";
import { WEB_DOCUMENT_CSP, WEB_DOCUMENT_SANDBOX } from "../document.ts";
import { signPost } from "../post-signature.ts";
import { PAGE_FAILED } from "../protocol.ts";

export interface PageRequest {
  readonly path: string;
  readonly method: string;
  readonly query: Record<string, string>;
  readonly body: Uint8Array;
}

/** The part of the web service that reaches a peer's pages. */
export interface PeerPages {
  fetchPage(
    pubkey: string,
    path: string,
    query: Record<string, string>,
  ): Promise<{ body?: string }>;
  fetchPost(
    pubkey: string,
    path: string,
    body: Record<string, string>,
    query?: Record<string, string>,
  ): Promise<{ body?: string }>;
  fetchHead(pubkey: string, path: string): Promise<{ body?: string }>;
}

function postFields(body: Uint8Array): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(new TextDecoder().decode(body)));
}

/** A page of the peer `key`; `prepare` gives it the document chrome. The error
 *  of a page that could not be made may say why, which is its owner's to know:
 *  `toOwner` says that whoever asks is on this computer. */
export async function answerPeerPage(
  web: PeerPages,
  key: string,
  { path, method, query, body }: PageRequest,
  prepare: (html: string) => string | Promise<string>,
  toOwner: boolean,
): Promise<WebAssetResponse> {
  try {
    const page =
      method === "POST"
        ? await web.fetchPost(key, path, postFields(body), query)
        : method === "HEAD"
          ? await web.fetchHead(key, path)
          : await web.fetchPage(key, path, query);
    return {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": `${WEB_DOCUMENT_CSP}; sandbox ${WEB_DOCUMENT_SANDBOX}`,
      },
      body: method === "HEAD" ? "" : await prepare(page.body ?? ""),
    };
  } catch (err) {
    const code =
      (err as { code?: string } | null | undefined)?.code ||
      (err instanceof Error ? err.message : String(err));
    if (code === "ERENDER")
      return { status: 500, body: toOwner && err instanceof Error ? err.message : PAGE_FAILED };
    return { status: code === "ETIMEDOUT" ? 504 : code === "ENOENT" ? 404 : 503, body: code };
  }
}

/** A file of this computer, asked for at one of the gateway's two hosts
 *  (local-gateway.ts). The caller has checked who asks for it. */
export async function answerLocalFile({
  path,
  method,
  query,
  body,
  host,
  origin,
}: PageRequest & {
  readonly host: string;
  readonly origin?: string | undefined;
}): Promise<WebAssetResponse> {
  const { serveLocalFileRequest } = await import("./local-gateway.ts");
  if (method !== "POST") return serveLocalFileRequest({ path, method, query, host, origin });
  const post = postFields(body);
  const { getWebIdentity } = await import("../config.ts");
  const auth = await signPost((await getWebIdentity()).pubkey, path, query, post);
  return serveLocalFileRequest({ path, method, query, post, auth, host, origin });
}
