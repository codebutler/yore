// proxy.ts — Server's HTTP plugin: guest HTTP ↔ net-web webReq.
// Loads without opening Server/Surf windows. DNS labels carry the full key;
// the display name prefix is ignored.
//
// One wildcard lwIP listener reaches this handler on the gateway and identity
// addresses. The local endpoint and Host header select the requested identity.
//
// net-web/index is lazy-imported so the unknown-Host directory path stays
// headless under `bun test` (index → bootstrap → network → keyboard/DOM).

import type { ProxyConn } from "../../vnet/internal/proxy/types.ts";
import { getIdentitySync } from "../../neighbors/identity.ts";
import {
  matches,
  IDENTITY_YORE,
  pubkeyFromDnsLabel,
  pubkeyFromSplitDnsRest,
  splitPubkeyDnsLabels,
  isYore6Address,
} from "../../vnet/internal/yore6-addr.ts";
import { listProxyDnsZones } from "../../vnet/internal/proxy/registry.ts";
import {
  parseCidr,
  parseCidr6,
  resolveGatewayCidr6,
  DEFAULT_CONFIG,
} from "../../vnet/internal/config.ts";
import { readHttpRequest, writeHttpResponse } from "./proxy-http.ts";
import {
  hostLooksLikeAddress,
  renderDirectoryPage,
  stripHostPort,
  type DirectoryServer,
} from "./directory-page.ts";
// Host match is a pure leaf (safe under bun test). The VFS-touching serve
// path is dynamically imported only when Host is local.<zone> — a static
// import of local-gateway.ts pulls vfs and breaks proxy-*.test.ts via a
// circular export (subscribe not yet bound).
import { matchLocalFileHost } from "./local-gateway-host.ts";

function peerKeyFromHost(hostHeader: string | undefined): string | null {
  if (!hostHeader) return null;
  const host = stripHostPort(hostHeader);
  if (!host || hostLooksLikeAddress(hostHeader)) return null;
  const labels = host.split(".");
  // A 64-hex key cannot fit one 63-char DNS label, so every name this system
  // emits spans the FIRST TWO labels: `<name>-<32>.<32>.<zone>`, or
  // `<32>.<32>.pk.<zone>` with no display name. Reading only labels[0] would
  // match the first half against pubkeyFromDnsLabel's 32-hex form and route
  // on half a key — which resolves to nobody.
  if (labels.length >= 2) {
    const split = pubkeyFromSplitDnsRest(`${labels[0]}.${labels[1]}`);
    if (split) return split;
  }
  return pubkeyFromDnsLabel(labels[0] ?? host);
}

/** Host names a peer we can serve on this connection (yore6 must match dest). */
function routablePeerKey(hostHeader: string | undefined, destAddr: string): string | null {
  if (hostLooksLikeAddress(hostHeader)) return null;
  const key = peerKeyFromHost(hostHeader);
  if (!key) return null;
  if (destAddr && isYore6Address(destAddr)) {
    if (!matches(IDENTITY_YORE, key, destAddr)) return null;
  }
  return key;
}

// Test seam: overrides getIdentitySync()'s pubkey so the self-divert path is
// exercisable under bun test (identity lives in IndexedDB, absent headless).
let selfKeyOverride: string | null = null;
export function setSelfKeyForTests(key: string | null) {
  selfKeyOverride = key;
}

function ownKey(): string | null {
  return selfKeyOverride ?? getIdentitySync()?.pubkey ?? null;
}

/**
 * Self-divert (L4): when the request addresses this Yore computer's OWN yore6 /128 by
 * address literal (no Host, raw [v6] Host, or the yore6 dest itself), serve
 * as SELF instead of falling to the directory. Verified with matches() —
 * a truncated hint alone never selects a key.
 */
function selfKeyForAddress(hostHeader: string | undefined, destAddr: string): string | null {
  const me = ownKey();
  if (!me) return null;
  const candidates: string[] = [];
  if (destAddr && isYore6Address(destAddr)) candidates.push(destAddr);
  const host = hostHeader ? stripHostPort(hostHeader) : "";
  if (host && host !== destAddr && isYore6Address(host)) candidates.push(host);
  for (const addr of candidates) {
    if (matches(IDENTITY_YORE, me, addr)) return me;
  }
  return null;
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

/** The subset of the net-web façade the proxy uses (mockable in tests). */
interface NetWebFacade {
  ensureNetworkForBrowse(): void;
  fetchPage(
    pubkey: string,
    path: string,
    query: Record<string, string>,
  ): Promise<{ body?: string }>;
  fetchPost(pubkey: string, path: string, body: Record<string, string>): Promise<{ body?: string }>;
  getServers(): unknown[];
}

// Test seam: bun test can't import the live façade (index → bootstrap →
// network → DOM), so tests inject a fake here.
let netWebOverride: NetWebFacade | null = null;
export function setNetWebForTests(mod: NetWebFacade | null) {
  netWebOverride = mod;
}

async function loadNetWeb(): Promise<NetWebFacade> {
  return netWebOverride ?? import("../../web.ts");
}

let dnsNamesCache: { name: string; pubkey: string }[] = [];

function serversToDnsNames(servers: DirectoryServer[]) {
  return servers
    .filter((s) => s.hostname && s.pubkey)
    .flatMap((s) => {
      // Match the shape formatProxyNodeUrl emits: the 64-hex key spans two
      // labels. A single `name-<64hex>` label would exceed the 63-char limit.
      let labels: { a: string; b: string };
      try {
        labels = splitPubkeyDnsLabels(s.pubkey);
      } catch {
        return [];
      }
      return [
        {
          name: `${String(s.hostname).toLowerCase()}-${labels.a}.${labels.b}`,
          pubkey: s.pubkey,
        },
      ];
    });
}

async function directoryHtml(): Promise<string> {
  const zone = listProxyDnsZones()[0] || "yore.internal";
  let servers: DirectoryServer[] = [];
  try {
    const nw = await loadNetWeb();
    servers = nw.getServers() as DirectoryServer[];
    dnsNamesCache = serversToDnsNames(servers);
  } catch {
    servers = [];
  }
  return renderDirectoryPage({
    servers,
    zone,
    gatewayIp: parseCidr(DEFAULT_CONFIG.gatewayCidr).ip,
    // "auto" resolves via this Yore computer's key (legacy shared ULA before identity).
    gatewayIp6: parseCidr6(resolveGatewayCidr6(DEFAULT_CONFIG, ownKey())).ip,
  });
}

async function writeDirectory(writable: WritableStream<Uint8Array>, headOnly: boolean) {
  await writeHttpResponse(writable, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
    body: headOnly ? "" : await directoryHtml(),
  });
}

export async function handleConnection(conn: ProxyConn): Promise<void> {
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

  // http://local.<zone>/<vfs-path> — Surf Gecko file:// gateway (#875).
  // Checked before peer-key / directory routing so the reserved label never
  // falls through as an unknown Host.
  if (matchLocalFileHost(req.headers.host, listProxyDnsZones())) {
    const { serveLocalFileRequest } = await import("./local-gateway.ts");
    const local = await serveLocalFileRequest({
      path: req.path,
      method: req.method,
      query: req.query,
      post: req.method === "POST" ? bodyToPostFields(req.body) : undefined,
      host: req.headers.host,
      origin: req.headers.origin,
      referer: req.headers.referer,
    });
    await writeHttpResponse(conn.socket.writable, local);
    return;
  }

  const key =
    routablePeerKey(req.headers.host, conn.destAddr) ??
    // Address-literal requests to our OWN yore6 /128 self-divert instead of
    // showing the directory (a name-keyed Host that mismatched the dest
    // still gets the directory — routablePeerKey handled that above).
    (hostLooksLikeAddress(req.headers.host)
      ? selfKeyForAddress(req.headers.host, conn.destAddr)
      : null);
  if (!key) {
    // Missing / IP / unknown Host → directory of hostnames (v4 + v6).
    if (req.method !== "GET" && req.method !== "HEAD") {
      await writeHttpResponse(conn.socket.writable, { status: 405, body: "Method Not Allowed" });
      return;
    }
    await writeDirectory(conn.socket.writable, req.method === "HEAD");
    return;
  }

  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "POST") {
    await writeHttpResponse(conn.socket.writable, { status: 405, body: "Method Not Allowed" });
    return;
  }

  conn.peerKey = key;

  const nw = await loadNetWeb();
  // Dial only when proxying a peer page — directory answers are local.
  try {
    await nw.ensureNetworkForBrowse();
  } catch {
    /* best-effort */
  }

  try {
    const page =
      req.method === "POST"
        ? await nw.fetchPost(key, req.path, bodyToPostFields(req.body))
        : await nw.fetchPage(key, req.path, req.query);
    const html = page?.body ?? "";
    await writeHttpResponse(conn.socket.writable, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
      body: req.method === "HEAD" ? "" : html,
    });
  } catch (err) {
    const code = err instanceof Error ? err.message : String(err);
    const status = code === "ETIMEDOUT" ? 504 : code === "ENOENT" ? 404 : 503;
    await writeHttpResponse(conn.socket.writable, {
      status,
      body: code,
    });
  }
}

/**
 * Optional Settings / share-sheet labels (not required for DNS).
 * Sync contract from ProxyModule — returns the last roster snapshot seen by
 * a live handleConnection; empty until then (Settings also builds URLs from
 * identity directly).
 */
export function listDnsNames(): { name: string; pubkey: string }[] {
  return dnsNamesCache;
}
