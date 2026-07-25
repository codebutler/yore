// proxy.ts — Server's cb6 HTTP plugin: guest HTTP ↔ net-web webReq.
// Loads without opening Server/Surf windows. DNS labels carry the full key;
// the display name prefix is ignored.

import type { ProxyConn } from "../vnet/proxy/types.ts";
import { matches, IDENTITY_NET_FS, pubkeyFromDnsLabel } from "../vnet/cb6-addr.ts";
import { readHttpRequest, writeHttpResponse } from "./proxy-http.ts";
import { fetchPage, fetchPost, getServers, ensureNetworkForBrowse } from "./index.ts";

function peerKeyFromHost(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  const host = hostHeader.split(":")[0]!.toLowerCase();
  const labels = host.split(".");
  if (labels.length >= 3 && labels[1] === "pk") {
    return pubkeyFromDnsLabel(labels[0]!);
  }
  if (labels.length >= 2) {
    return pubkeyFromDnsLabel(labels[0]!);
  }
  return pubkeyFromDnsLabel(host);
}

function bodyToPostFields(body: Uint8Array): Record<string, string> {
  const text = new TextDecoder().decode(body);
  const out: Record<string, string> = {};
  if (!text) return out;
  for (const part of text.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    const k = decodeURIComponent(eq < 0 ? part : part.slice(0, eq));
    const v = decodeURIComponent(eq < 0 ? "" : part.slice(eq + 1));
    out[k] = v;
  }
  return out;
}

export async function handleConnection(conn: ProxyConn): Promise<void> {
  try {
    await ensureNetworkForBrowse();
  } catch {
    /* best-effort */
  }

  let req;
  try {
    req = await readHttpRequest(conn.socket.readable);
  } catch {
    await writeHttpResponse(conn.socket.writable, {
      status: 400,
      body: "Bad Request",
    });
    return;
  }

  const key = peerKeyFromHost(req.headers.host);
  if (!key || !matches(IDENTITY_NET_FS, key, conn.destAddr)) {
    await writeHttpResponse(conn.socket.writable, {
      status: 400,
      body: "Bad Host: use name-<fullkey>.surf.internal",
    });
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "POST") {
    await writeHttpResponse(conn.socket.writable, { status: 405, body: "Method Not Allowed" });
    return;
  }

  try {
    const page =
      req.method === "POST"
        ? await fetchPost(key, req.path, bodyToPostFields(req.body))
        : await fetchPage(key, req.path, req.query);
    const html = page?.body ?? "";
    await writeHttpResponse(conn.socket.writable, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: req.method === "HEAD" ? "" : html,
    });
  } catch (err) {
    const code = err instanceof Error ? err.message : String(err);
    const status = code === "ETIMEDOUT" ? 504 : 503;
    await writeHttpResponse(conn.socket.writable, {
      status,
      body: code,
    });
  }
}

/** Optional Settings / share-sheet labels (not required for DNS). */
export function listDnsNames(): { name: string; pubkey: string }[] {
  return getServers()
    .filter((s) => s.hostname && s.pubkey)
    .map((s) => ({
      name: `${String(s.hostname).toLowerCase()}-${s.pubkey}`,
      pubkey: s.pubkey,
    }));
}
