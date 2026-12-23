// Net-web host. Receives `webReq` from peers, serves pages out of the
// configured site root, and sends `webResp` back. Security policy:
//
// • Only files at or under the site root are reachable; the path is
//   site-relative (the site root is the peer-visible '/').
// • Wren executes here, then Markdown is compiled into browser-ready HTML.
// • POST can mutate the page's sandboxed Store; HEAD never executes Wren.
//
// One fixed site per machine. The host serves the DEPLOYED copy at
// publicRoot() (web's data folder) — Spin's authoring source at
// siteRoot() (the site folder) is the working tree, and edits don't reach peers
// until the author hits Publish. Both dirs are seeded at site creation with
// the same starter, so "never published" isn't a special case here.
// Responses carry our hostname so the client can label this pubkey.

import { stat as vfsStat, list as vfsList } from "../../files.ts";
import {
  KIND_INFO,
  KIND_GET,
  KIND_HEAD,
  KIND_POST,
  MAX_BYTES,
  PROTOCOL_VERSION,
  type WebReqBody,
  type WebReqPayload,
  type WebResp,
  type WebPageEntry,
} from "../protocol.ts";
import { getActions, type NetWebActions } from "./lobby.ts";
import { startHostRendezvous, stopHostRendezvous } from "./rendezvous.ts";
import { noteSharingRequest } from "../../sharing/internal/activity.ts";
import { publicRoot, getWebIdentity, getServingEnabledSync } from "../config.ts";
import { ensurePublicIndex } from "./ensure-public.ts";
import { renderWebDocument } from "../document.ts";
import { isPage, pageText } from "../pages.ts";
import { renderPage } from "../render.ts";
import { logRequest } from "../request-log.ts";
import { SELF } from "../../yorenet/internal/fabric.ts";
import { postDebug, verifyPost, type PostSignature } from "../post-signature.ts";
import { kvGet } from "../storage.ts";
import { throughLink } from "../../files/links.ts";
import { webSiteTransport } from "./transport.ts";

/** How many requests of one visitor, and of all, are answered at a time. The
 *  others are told to come back: pages with scripts are made one by one. */
const VISITOR_REQUESTS = 4;
const ALL_REQUESTS = 32;
/** How long a visitor's path may be, and what their request says besides it. */
const PATH_LENGTH = 2000;
const FIELDS_LENGTH = 256 * 1024;

const KINDS: readonly unknown[] = [KIND_INFO, KIND_HEAD, KIND_GET, KIND_POST];

/** How long the names and values of a form or a query are together; endless for
 *  what is neither. */
function fieldsLength(fields: unknown): number {
  if (fields === undefined || fields === null) return 0;
  if (typeof fields !== "object") return Infinity;
  let length = 0;
  for (const [name, value] of Object.entries(fields)) {
    if (typeof value !== "string") return Infinity;
    length += name.length + value.length;
  }
  return length;
}

/** Whether a visitor's request is one, and no longer than a request is. */
function isRequest(payload: WebReqPayload): boolean {
  const { reqId, kind, path, query, body }: Partial<Record<keyof WebReqBody | "reqId", unknown>> =
    payload;
  return (
    typeof reqId === "string" &&
    reqId.length <= 200 &&
    KINDS.includes(kind) &&
    (kind === KIND_INFO || (typeof path === "string" && path.length <= PATH_LENGTH)) &&
    fieldsLength(query) + fieldsLength(body) <= FIELDS_LENGTH
  );
}

let started = false;
/** One-shot heal so Serving-on never answers ENOENT for an empty Public. */
let publicReady: Promise<void> | null = null;
function ensurePublicReady(): Promise<void> {
  // Only cache a *successful* seed. Soft failures used to resolve the promise
  // with public still empty, and every later GET skipped the heal forever.
  return (publicReady ??= getWebIdentity()
    .catch(() => ({ hostname: "MY-COMPUTER", pubkey: "" }))
    .then((identity) => ensurePublicIndex({ hostname: identity.hostname }))
    .then(() => {})
    .catch((err: unknown) => {
      console.warn("[net-web/host] ensurePublicIndex failed:", err);
      publicReady = null; // retry next request
      // Don't fail the request on seed errors — servePage still returns ENOENT
      // if Public is empty; a later request can heal once VFS is ready.
    }));
}

// The minimal shape this module reads off a VFS record / listing entry.
// vfs/index.js's stat()/list() are untyped JS (return `any`) — this is the
// real shape a folder/webpage/note record has, per sdk/system/files/internal/user-fs.js's
// documented record shape.
interface FileEntry {
  type: string;
  name: string;
  path: string;
  body?: unknown;
  size?: number;
}

export function start() {
  if (started) return;
  const actions = getActions();
  if (actions) {
    actions.recvReq((payload, peerId) => handleRequestOn(payload, peerId, actions));
  }
  started = true;
  // Also join our own pubkey rendezvous room (M8.3) so peers can reach this
  // site directly by pubkey without relying on the shared lobby.
  void getWebIdentity()
    .then((id) => {
      if (!started || !id.pubkey) return;
      return startHostRendezvous(id.pubkey, handleRequestOn);
    })
    .catch((err: unknown) => {
      console.warn("[net-web/host] pubkey rendezvous start failed:", err);
    });
}

export function stop() {
  started = false;
  stopHostRendezvous();
}

/** Run a local request directly without going through the lobby room: here, or
 *  in the process that serves the site. */
export function serveLocal(payload: WebReqPayload | null | undefined): Promise<WebResp> {
  return webSiteTransport()?.serve(payload) ?? serve(payload);
}

/** The visitors who wait for an answer, once for each request. */
const waiting: string[] = [];

/** `serve` for a visitor, unless they or all of them ask for too much at once. */
async function serveVisitor(payload: WebReqPayload, peer: string): Promise<WebResp> {
  if (
    waiting.length >= ALL_REQUESTS ||
    waiting.filter((each) => each === peer).length >= VISITOR_REQUESTS
  )
    return { ok: false, error: "EBUSY" };
  waiting.push(peer);
  try {
    return await serve(payload);
  } finally {
    waiting.splice(waiting.indexOf(peer), 1);
  }
}

// Core request logic — returns a response object. Shared by the wire
// handler (handleRequest) and the in-process loopback (handleLocal), so a
// peer's request and your own self-request run the exact same path.
async function serve(payload: WebReqPayload | null | undefined): Promise<WebResp> {
  if (!payload || payload.v !== PROTOCOL_VERSION) return { ok: false, error: "EPROTO" };
  if (!getServingEnabledSync()) return { ok: false, error: "EDISABLED" };
  await ensurePublicReady();
  switch (payload.kind) {
    case KIND_INFO:
      return doInfo();
    case KIND_HEAD:
      return servePage(payload.path, { method: "HEAD" });
    case KIND_GET:
      if (/^\/\.yore\/proof\/[a-f0-9]{128}$/.test(payload.path))
        return serveProof(payload.path.slice("/.yore/proof/".length));
      return servePage(payload.path, { query: payload.query || {}, method: "GET", post: {} });
    case KIND_POST: {
      postDebug("host-receive", {
        path: payload.path,
        fields: Object.keys(payload.body || {}),
        auth: !!payload.auth,
      });
      // Only the host can populate Req's identity fields. A caller's form
      // fields never count as proof.
      const signer = await verifyPost(
        (await getWebIdentity()).pubkey,
        payload.path,
        payload.query || {},
        payload.body || {},
        payload.auth,
      );
      if (!signer) return { ok: false, error: "EAUTH" };
      return servePage(payload.path, {
        query: payload.query || {},
        method: "POST",
        post: payload.body || {},
        signer,
      });
    }
    default:
      return { ok: false, error: "EINVAL" };
  }
}

async function serveProof(signature: string): Promise<WebResp> {
  const proof = await kvGet(`proof-${signature}`);
  if (typeof proof !== "string" || proof.length > MAX_BYTES) return { ok: false, error: "ENOENT" };
  const { hostname } = await getWebIdentity();
  return {
    ok: true,
    data: {
      type: "webpage",
      name: "Signed proof",
      path: `/.yore/proof/${signature}`,
      body: proof,
      hostname,
    },
  };
}

export async function handleRequestOn(
  payload: WebReqPayload | null | undefined,
  peerId: string | typeof SELF,
  actions: NetWebActions,
) {
  const reqId = payload && payload.reqId;
  if (!reqId) return;
  if (typeof peerId === "string" && !isRequest(payload)) {
    // Not in the log of requests, which would keep whatever it is.
    const id: unknown = reqId;
    if (typeof id === "string" && id.length <= 200)
      actions.sendResp({ ok: false, error: "EINVAL", v: PROTOCOL_VERSION, reqId }, peerId);
    return;
  }
  // A visitor, not this computer viewing its own site. Whoever comes proves
  // nothing in this room, so the visit is noted under nobody's name or key: a
  // peer id says nothing of who has the same one elsewhere.
  if (typeof peerId === "string" && getServingEnabledSync()) {
    noteSharingRequest("web", peerId, "", "");
  }
  const t0 = performance.now();
  let resp: WebResp;
  try {
    resp = await (typeof peerId === "string" ? serveVisitor(payload, peerId) : serve(payload));
  } catch (e) {
    console.warn("[net-web/host] handler threw:", e);
    resp = { ok: false, error: "EINTERNAL" };
  }
  // Wire input can omit kind even though authored requests require it.
  const requestLogFields: { kind?: string } = payload;
  logRequest({
    time: Date.now(),
    // peerId is a string for real peers, but the network layer's loopback
    // delivery uses a Symbol (SELF) — normalize so the log's contract stays
    // "peer is a string". Symbol → "self"; anything else non-string → "self".
    peer: typeof peerId === "string" ? peerId : "self",
    kind: requestLogFields.kind ?? "?",
    path: payload.path || "",
    ok: resp.ok,
    error: resp.ok ? undefined : resp.why ? `${resp.error}: ${resp.why}` : resp.error,
    ms: Math.round(performance.now() - t0),
  });
  try {
    // Why a page failed is its owner's to know.
    if (!resp.ok && typeof peerId === "string") delete resp.why;
    actions.sendResp({ ...resp, v: PROTOCOL_VERSION, reqId }, peerId);
  } catch (e) {
    console.warn("[net-web/host] resp send failed:", e);
  }
}

// Site-relative path → cleaned '/...'; rejects `..` escapes. '' / '/' map
// to the site root.
function normalizeRel(p: string) {
  if (typeof p !== "string" || p === "") return "/";
  if (!p.startsWith("/")) p = "/" + p;
  const out = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") return null;
    out.push(seg);
  }
  return "/" + out.join("/");
}

// Pages (markdown-ish records) directly in `dir` — site-relative paths.
// Used for the info response's page list.
async function listPages(dir: string): Promise<WebPageEntry[]> {
  let entries: FileEntry[] = [];
  try {
    entries = (await vfsList(dir)) as FileEntry[];
  } catch {
    return [];
  }
  return entries.filter(isPage).map((e) => ({
    name: e.name,
    path: e.path.slice(publicRoot().length),
  }));
}

// Recognized index filenames, in priority order — html before md is a
// deliberate, documented choice (matching conventional web servers) so the
// pick is stable when a folder has BOTH index.html and index.md, rather than
// an accident of alphabetical sorting.
const INDEX_NAMES = ["index.html", "index.htm", "index.md", "index.markdown"];
const INDEX_RE = /^index(\.\w+)?$/i;

// A folder's landing page: the highest-priority index.* present, else any
// other index.*, else the first page (so a populated folder still resolves),
// else null. Returns the full VFS path. This is the directory-index rule —
// requesting "/" or "/blog/" serves the index inside that folder.
async function folderIndex(fullDir: string): Promise<string | null> {
  let entries: FileEntry[] = [];
  try {
    entries = (await vfsList(fullDir)) as FileEntry[];
  } catch {
    return null;
  }
  const pages = entries.filter(isPage).sort((a, b) => a.name.localeCompare(b.name));
  for (const name of INDEX_NAMES) {
    const hit = pages.find((e) => e.name.toLowerCase() === name);
    if (hit) return hit.path;
  }
  const anyIndex = pages.find((e) => INDEX_RE.test(e.name));
  return (anyIndex || pages.at(0))?.path ?? null;
}

async function doInfo(): Promise<WebResp> {
  const { hostname } = await getWebIdentity();
  const home = await folderIndex(publicRoot());
  return {
    ok: true,
    data: {
      hostname,
      home: home ? home.slice(publicRoot().length) : null,
      pages: await listPages(publicRoot()),
    },
  };
}

// Render the page at relPath with the request context (query / method /
// post). Shared by GET and POST — the only difference is what data the
// page's scripts see (POST carries a body; GET doesn't), so a reload (GET,
// no body) re-runs read-only and never repeats a POST's mutation.
//
// A request that resolves to a folder (the root, or any subfolder like
// "/blog/") serves that folder's index page, so yore://host/ and
// yore://host/blog/ both land on a page.
async function servePage(
  relPath: string,
  reqCtx: {
    query?: Record<string, string>;
    method?: string;
    post?: Record<string, string>;
    signer?: PostSignature | null;
  },
): Promise<WebResp> {
  const rel0 = normalizeRel(relPath);
  if (rel0 == null) return { ok: false, error: "EINVAL" };
  let full = rel0 === "/" ? publicRoot() : publicRoot() + rel0;
  let rec: FileEntry | null;
  try {
    rec = (await vfsStat(full)) as FileEntry | null;
  } catch {
    return { ok: false, error: "ENOENT" };
  }
  if (rec && rec.type === "folder") {
    const indexPath = await folderIndex(full);
    if (!indexPath) return { ok: false, error: "ENOENT" };
    full = indexPath;
    try {
      rec = (await vfsStat(full)) as FileEntry | null;
    } catch {
      return { ok: false, error: "ENOENT" };
    }
  }
  if (!rec || !isPage(rec)) return { ok: false, error: "ENOENT" };
  // What a link leads to was not published.
  if (await throughLink(full, publicRoot())) return { ok: false, error: "ENOENT" };

  const rel = full.slice(publicRoot().length) || "/";
  if (reqCtx.method === "HEAD") {
    const { hostname } = await getWebIdentity();
    return { ok: true, data: { type: "webpage", name: rec.name, path: rel, body: "", hostname } };
  }
  if ((rec.size ?? 0) > MAX_BYTES) return { ok: false, error: "ETOOBIG" };
  const body = await pageText(rec);
  let rendered: string;
  try {
    rendered = await renderPage(body, { path: rel, ...reqCtx });
  } catch (e) {
    // Never the page as it was written: its scripts are in it.
    console.warn("[net-web/host] render failed:", rel, e);
    return { ok: false, error: "ERENDER", why: e instanceof Error ? e.message : String(e) };
  }
  rendered = renderWebDocument(rendered, rel);
  if (new TextEncoder().encode(rendered).length > MAX_BYTES) {
    return { ok: false, error: "ETOOBIG" };
  }
  // Include our hostname so the client can show a friendly label for this
  // pubkey even if it never saw our presence broadcast.
  const { hostname } = await getWebIdentity();
  return {
    ok: true,
    data: { type: "webpage", name: rec.name, path: rel, body: rendered, hostname },
  };
}
