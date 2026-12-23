import { shownName } from "../../../std/shown-name.ts";
import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
// proxy.ts — Server's HTTP plugin: guest HTTP ↔ net-web webReq.
// Loads without opening Server/Surf windows. Key-bearing DNS labels are
// self-describing; friendly HTTP hosts resolve against the live server roster.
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
import { WEB_DOCUMENT_CSP, WEB_DOCUMENT_SANDBOX, WEB_ASSET_ROOT } from "../document.ts";
import { formatProxyNodeUrl } from "../../vnet/internal/proxy/dns.ts";
import { getLocalCaPem, LOCAL_CA_HTTP_PATH } from "../../vnet/internal/proxy/local-ca.ts";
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
import {
  answersLocalRequest,
  isSameLocalOrigin,
  matchLocalFileHost,
} from "./local-gateway-host.ts";
import { askForSite, shownAddress } from "./ask.ts";
import { isPageNavigation } from "./navigation.ts";
import { isNamed } from "../../neighbors/internal/peer-names.ts";
import { signPost } from "../post-signature.ts";
import { PAGE_FAILED, SITE_OLD, SITE_UNPROVEN, SITE_UNREACHABLE } from "../protocol.ts";
import { webDocumentHost } from "../../../platform/web-document-host.ts";

/** The Host without its port and the dot that may end a full name. */
const hostName = (hostHeader: string | undefined) =>
  stripHostPort(hostHeader ?? "").replace(/\.$/, "");

/** `host` without the zone of Yore's that it is in; null when it is in none. */
function withinZone(host: string): string | null {
  for (const zone of listProxyDnsZones()) {
    if (host === zone) return "";
    if (host.endsWith(`.${zone}`)) return host.slice(0, -zone.length - 1);
  }
  return null;
}

/**
 * Whether this gateway answers for a Host: an address, a computer's name (one
 * label), a name in a zone of Yore's or a record of the user's own. A page of
 * the Internet whose name was made to lead here has another one.
 */
async function answersForHost(hostHeader: string | undefined): Promise<boolean> {
  if (hostLooksLikeAddress(hostHeader)) return true;
  const host = hostName(hostHeader);
  if (!host.includes(".") || withinZone(host) !== null) return true;
  const { getConfig } = await import("../../vnet.ts");
  return (getConfig().dnsRecords ?? []).some(({ name }) => name.toLowerCase() === host);
}

function peerKeyFromHost(hostHeader: string | undefined): string | null {
  if (hostLooksLikeAddress(hostHeader)) return null;
  // A key in a name counts only in a zone of Yore's: any domain can have one.
  const inZone = withinZone(hostName(hostHeader));
  if (!inZone) return null;
  const labels = inZone.split(".");
  // A 64-hex key cannot fit one 63-char DNS label, so every name this system
  // emits spans the FIRST TWO labels: `<name>-<32>.<32>.<zone>`, or
  // `<32>.<32>.pk.<zone>` with no display name. Reading only labels[0] would
  // match the first half against pubkeyFromDnsLabel's 32-hex form and route
  // on half a key — which resolves to nobody.
  if (labels.length >= 2) {
    const split = pubkeyFromSplitDnsRest(`${String(labels[0])}.${String(labels[1])}`);
    if (split) return split;
  }
  return pubkeyFromDnsLabel(labels[0] ?? "");
}

/** Host names a peer we can serve on this connection (yore6 must match dest). */
async function routablePeerKey(
  hostHeader: string | undefined,
  destAddr: string,
): Promise<string | null> {
  if (hostLooksLikeAddress(hostHeader)) return null;
  const key = peerKeyFromHost(hostHeader);
  const matchesDestination = (candidate: string) =>
    !isYore6Address(destAddr) || matches(IDENTITY_YORE, candidate, destAddr);
  // Never reinterpret a key-bearing Host as a friendly name after a mismatch.
  if (key) return matchesDestination(key) ? key : null;

  // hostResolve also accepts discovered computer names. Their HTTP Host must
  // select the same full identity as DNS, including on the receiving peer.
  // Keep unknown names on the directory path, and reject an ambiguous name
  // on the IPv4 gateway rather than arbitrarily choosing a publisher.
  const host = hostName(hostHeader);
  if (!host || host.includes(".")) return null;
  try {
    const nw = await loadNetWeb();
    const keys = new Set(
      nw
        .getServers()
        .filter(
          (server) => server.hostname.toLowerCase() === host && matchesDestination(server.pubkey),
        )
        .map((server) => server.pubkey),
    );
    return keys.size === 1 ? checkedInvariant([...keys][0], "required [...keys][0]") : null;
  } catch {
    return null;
  }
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
  return Object.fromEntries(new URLSearchParams(new TextDecoder().decode(body)));
}

/** Who asks, when it is a page from the user's files and not a site with a key. */
const FILES = "files";

/** The site a request's Origin or Referer names: `key` for the one asked itself,
 *  FILES or another site's key; null for what is no page of Yore's. */
function pageSite(from: string | undefined, host: string | undefined, key: string): string | null {
  if (!from) return null;
  if (host && isSameLocalOrigin(host, from)) return key;
  let name: string;
  try {
    name = new URL(from).hostname;
  } catch {
    return null;
  }
  return matchLocalFileHost(name, listProxyDnsZones()) ? FILES : peerKeyFromHost(name);
}

/** What a question calls a site. `from`: the address of the page that asks, if it
 *  says it. */
async function siteName(site: string, from?: string): Promise<string> {
  if (site === FILES) {
    const page = from ? new URL(from).pathname : "/";
    const shown = page === "/" ? null : shownAddress(page);
    return shown ? `a page from your files (${shown})` : "a page from your files";
  }
  if (site === ownKey()) return "your own site";
  const start = site.slice(0, 8);
  const server = (await loadNetWeb()).getServers().find(({ pubkey }) => pubkey === site);
  // A name it gave itself: it cannot end the quotation.
  const name = shownName(server?.hostname.replace(/["“”„‟«»〝〞〟＂]/g, ""));
  return name ? `the site of “${name}” (${start})` : `the site ${start}…`;
}

/** What is asked of a site: the path, and the query as it is sent on. */
function addressOf({ path, query }: { path: string; query: Record<string, string> }): string {
  const asked = new URLSearchParams(query).toString();
  return asked ? `${path}?${asked}` : path;
}

const sentence = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** Answers a page whose question got no yes: it stays as it is, or says why. */
async function answerUnagreed(
  answer: "no" | "busy" | "refused",
  writable: WritableStream<Uint8Array>,
): Promise<void> {
  await writeHttpResponse(
    writable,
    answer === "refused"
      ? { status: 429, body: "You said no to this site a moment ago. Try again in five minutes." }
      : { status: 204, statusText: "No Content", body: "" },
  );
}

/** An app link is opened here, without navigating the engine's tab. `site` is
 *  whose page has it. */
async function handleAppLink(
  { path, method, headers }: { path: string; method: string; headers: Record<string, string> },
  site: string,
  writable: WritableStream<Uint8Array>,
): Promise<boolean> {
  const match = /^\/\.yore\/open\/(.+)$/.exec(path);
  if (!match) return false;
  let target: string;
  try {
    target = decodeURIComponent(checkedInvariant(match[1], "required match[1]"));
  } catch {
    return false;
  }
  const { parseSchemeUrl, dispatchUrl, appForScheme, fromExternalLink } =
    await import("../../urls.ts");
  const parsed = parseSchemeUrl(target);
  if (!parsed || parsed.scheme === "yore") return false;
  if (method !== "GET") {
    await writeHttpResponse(writable, { status: 405, body: "Method Not Allowed" });
    return true;
  }
  // What a page only shows or fetches opens no app, and neither does a link to
  // another site's app link: the question names the site it is on.
  if (!isPageNavigation(headers) || pageSite(headers["referer"], headers["host"], site) !== site) {
    await writeHttpResponse(writable, {
      status: 403,
      body: "A link to an app opens only from the page it is on, in the same tab.",
    });
    return true;
  }
  // The dispatcher would open the address inside, and the question below is
  // about the one outside.
  if (fromExternalLink(target) !== null) {
    await writeHttpResponse(writable, { status: 400, body: "Bad Request" });
    return true;
  }
  const appId = appForScheme(parsed.scheme);
  if (!appId) {
    await writeHttpResponse(writable, {
      status: 404,
      body: `No app opens “${parsed.scheme}:” addresses.`,
    });
    return true;
  }
  const address = shownAddress(target);
  if (address === null) {
    await writeHttpResponse(writable, {
      status: 414,
      body: "This link to an app is too long to be shown whole, so it was not opened.",
    });
    return true;
  }
  const { APPS } = await import("../../apps.ts");
  const app = APPS[appId]?.label || appId;
  const answer = await askForSite(site, {
    title: "Open in app?",
    message: `${sentence(await siteName(site, headers["referer"]))} wants to open ${app} with this address:\n\n${address}`,
    yes: `Open ${app}`,
  });
  if (answer !== "yes") {
    await answerUnagreed(answer, writable);
    return true;
  }
  await dispatchUrl(target);
  await writeHttpResponse(writable, { status: 204, statusText: "No Content", body: "" });
  return true;
}

/** Whether a form may be sent to `address` on `key`'s site, signed as the user.
 *  Within a site it may; to another one the user is asked. Answers the request
 *  when not. */
async function mayPost(
  headers: Record<string, string>,
  address: string,
  host: string | undefined,
  key: string,
  writable: WritableStream<Uint8Array>,
): Promise<boolean> {
  // A browser too old to send an Origin with a form sends a Referer.
  const page = headers["origin"] ?? headers["referer"];
  const from = pageSite(page, host, key);
  if (from === key) return true;
  if (from === null) {
    await writeHttpResponse(writable, {
      status: 403,
      body: "This form does not come from a page of a Yore site, so it was not sent.",
    });
    return false;
  }
  const shown = shownAddress(address);
  if (shown === null) {
    await writeHttpResponse(writable, {
      status: 414,
      body: "The address of this form is too long to be shown whole, so it was not sent.",
    });
    return false;
  }
  const answer = await askForSite(from, {
    title: "Send this form?",
    message: `${sentence(await siteName(from, headers["referer"]))} wants to send a form to ${await siteName(key)}, to this address:\n\n${shown}\n\nIt will be signed as you.`,
    yes: "Send",
  });
  if (answer === "yes") return true;
  await answerUnagreed(answer, writable);
  return false;
}

/** What a page that did not come says. The words are ours: the error may be
 *  another computer's. */
const PAGE_ERRORS: Record<string, { status: number; body: string }> = {
  ENOENT: { status: 404, body: "This site has no such page." },
  ETIMEDOUT: { status: 504, body: "The computer this site is on did not answer in time." },
  EOFFLINE: { status: 503, body: SITE_UNREACHABLE },
  EOLD: { status: 503, body: SITE_OLD },
  EUNPROVEN: { status: 503, body: SITE_UNPROVEN },
  EDISABLED: { status: 503, body: "This site is switched off." },
  EAUTH: { status: 403, body: "This site did not accept the form's signature." },
};

/** The subset of the net-web façade the proxy uses (mockable in tests). */
interface NetWebFacade {
  ensureNetworkForBrowse(): void | Promise<void>;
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
  getServers(): DirectoryServer[];
}

// Test seam: bun test can't import the live façade (index → bootstrap →
// network → DOM), so tests inject a fake here.
let documentRendererOverride: ((html: string) => string) | null = null;
/** Headless protocol tests inject a renderer; real document behavior is browser-tested. */
export function setDocumentRendererForTests(renderer: ((html: string) => string) | null) {
  documentRendererOverride = renderer;
}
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
          name: `${s.hostname.toLowerCase()}-${labels.a}.${labels.b}`,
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
    servers = nw.getServers();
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

  const effectiveHost = req.headers.host || conn.tlsSni;
  if (!(await answersForHost(effectiveHost))) {
    await writeHttpResponse(conn.socket.writable, { status: 421, body: "" });
    return;
  }

  // Another computer gets this one's published site and nothing else: no files,
  // no app links, no other computer's pages, nothing signed as this one's user.
  const neighbor = !conn.ownSide;

  // Gateway-hosted per-profile Root CA certificate for guest trust stores
  // (e.g. `curl http://10.0.2.1/.yore/ca.pem`). Public certificate only.
  if (req.path === LOCAL_CA_HTTP_PATH && !neighbor) {
    if (req.method !== "GET" && req.method !== "HEAD") {
      await writeHttpResponse(conn.socket.writable, { status: 405, body: "Method Not Allowed" });
      return;
    }
    const caPem = await getLocalCaPem();
    await writeHttpResponse(conn.socket.writable, {
      status: 200,
      headers: {
        "content-type": "application/x-pem-file",
        "cache-control": "no-store",
      },
      body: req.method === "HEAD" ? "" : caPem,
    });
    return;
  }

  // http://local.<zone>/<vfs-path> — Surf Gecko file:// gateway (#875), and
  // http://site.<zone>/… for the user's own site. Checked before peer-key /
  // directory routing so the reserved labels never fall through as an unknown
  // Host.
  if (effectiveHost && matchLocalFileHost(effectiveHost, listProxyDnsZones())) {
    if (
      neighbor ||
      !answersLocalRequest(effectiveHost, {
        method: req.method,
        path: req.path,
        origin: req.headers.origin,
        referer: req.headers.referer,
      })
    ) {
      await writeHttpResponse(conn.socket.writable, { status: 403, body: "Forbidden" });
      return;
    }
    if (await handleAppLink(req, FILES, conn.socket.writable)) return;
    const { serveLocalFileRequest } = await import("./local-gateway.ts");
    const post = req.method === "POST" ? bodyToPostFields(req.body) : undefined;
    const auth = post
      ? await signPost(
          (await (await import("../config.ts")).getWebIdentity()).pubkey,
          req.path,
          req.query,
          post,
        )
      : undefined;
    const local = await serveLocalFileRequest({
      path: req.path,
      method: req.method,
      query: req.query,
      search: req.search,
      post,
      auth,
      host: effectiveHost,
      origin: req.headers.origin,
      referer: req.headers.referer,
    });
    if (
      req.method !== "HEAD" &&
      typeof local.body === "string" &&
      local.headers?.["content-type"]?.startsWith("text/html")
    ) {
      local.body = await webDocumentHost().rewriteLinks(local.body);
    }
    await writeHttpResponse(conn.socket.writable, local);
    return;
  }

  const key =
    (await routablePeerKey(effectiveHost, conn.destAddr)) ??
    // Address-literal requests to our OWN yore6 /128 self-divert instead of
    // showing the directory (a name-keyed Host that mismatched the dest
    // still gets the directory — routablePeerKey handled that above).
    (hostLooksLikeAddress(effectiveHost) ? selfKeyForAddress(effectiveHost, conn.destAddr) : null);
  if (neighbor && (!key || key !== ownKey())) {
    await writeHttpResponse(conn.socket.writable, { status: 404, body: "Not Found" });
    return;
  }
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

  if (neighbor && req.method === "POST") {
    await writeHttpResponse(conn.socket.writable, {
      status: 403,
      body: "This site takes a form only through the sender's own Yore computer.",
    });
    return;
  }

  // The visitor signs the form, so a page of the Internet cannot send one.
  if (
    req.method === "POST" &&
    !(await mayPost(req.headers, addressOf(req), effectiveHost, key, conn.socket.writable))
  )
    return;

  // The addresses links to apps and other sites are rewritten to act here.
  if (neighbor && /^\/\.yore\/(open|submit)(\/|$)/.test(req.path)) {
    await writeHttpResponse(conn.socket.writable, { status: 403, body: "Forbidden" });
    return;
  }

  conn.peerKey = key;

  if (!neighbor && (await handleAppLink(req, key, conn.socket.writable))) return;

  const nw = await loadNetWeb();
  const targetPath = /^\/\.yore\/(open|submit)\/(.+)$/.exec(req.path);
  if (targetPath) {
    try {
      const target = new URL(
        decodeURIComponent(checkedInvariant(targetPath[2], "required targetPath[2]")),
      );
      if (target.protocol !== "yore:") throw new Error("Unsupported scheme");
      await nw.ensureNetworkForBrowse();
      const authority = decodeURIComponent(target.hostname);
      const servers = nw.getServers();
      const peer = servers.find((s) => s.pubkey === authority || isNamed(s.hostname, authority));
      const pubkey = peer?.pubkey || (/^[a-f0-9]{64}$/i.test(authority) ? authority : null);
      if (!pubkey) {
        await writeHttpResponse(conn.socket.writable, {
          status: 503,
          body: "YoreNet site is offline or unknown",
        });
        return;
      }
      // Native GET forms replace the action's query with their submitted fields.
      if (targetPath[1] === "submit" && req.method === "GET")
        target.search = new URLSearchParams(req.query).toString();
      const origin = formatProxyNodeUrl({
        hostname: peer?.hostname || "",
        pubkey,
        zone: listProxyDnsZones()[0] || "yore.internal",
      });
      const destination = new URL(origin);
      destination.pathname = target.pathname;
      destination.search = target.search;
      destination.hash = target.hash;
      const location = destination.href;
      await writeHttpResponse(conn.socket.writable, {
        status: 307,
        headers: { location },
        body: "",
      });
    } catch {
      await writeHttpResponse(conn.socket.writable, { status: 400, body: "Invalid YoreNet link" });
    }
    return;
  }
  if (req.path.startsWith(WEB_ASSET_ROOT)) {
    await writeHttpResponse(
      conn.socket.writable,
      await webDocumentHost().serveAsset(req.path, req.method),
    );
    return;
  }
  // Dial only when proxying a peer page — directory answers are local.
  try {
    await nw.ensureNetworkForBrowse();
  } catch {
    /* best-effort */
  }

  try {
    const page =
      req.method === "POST"
        ? await nw.fetchPost(key, req.path, bodyToPostFields(req.body), req.query)
        : req.method === "HEAD"
          ? await nw.fetchHead(key, req.path)
          : await nw.fetchPage(key, req.path, req.query);
    const html =
      req.method === "HEAD"
        ? ""
        : documentRendererOverride
          ? documentRendererOverride(page.body ?? "")
          : await webDocumentHost().prepare(page.body ?? "");
    await writeHttpResponse(conn.socket.writable, {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": `${WEB_DOCUMENT_CSP}; sandbox ${WEB_DOCUMENT_SANDBOX}`,
      },
      body: html,
    });
  } catch (err) {
    const code = (err as { code?: string } | null | undefined)?.code ?? "";
    // The reason is for this computer's own side to know.
    const failed = {
      status: 500,
      body: !neighbor && err instanceof Error ? err.message : PAGE_FAILED,
    };
    const known = Object.hasOwn(PAGE_ERRORS, code) ? PAGE_ERRORS[code] : undefined;
    await writeHttpResponse(
      conn.socket.writable,
      code === "ERENDER"
        ? failed
        : (known ?? { status: 503, body: "This page could not be fetched." }),
    );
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
