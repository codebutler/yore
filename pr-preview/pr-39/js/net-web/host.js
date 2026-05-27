// Net-web host. Receives `webReq` from peers, serves pages out of the
// configured site root, and sends `webResp` back. Security policy:
//
// • Only files at or under the site root are reachable; the path is
//   site-relative (the site root is the peer-visible '/').
// • Page bodies are run through the PHP-style renderer (render.js) before
//   sending, so script source never leaves this machine.
// • No writes — the web protocol is read-only over the wire.
//
// One fixed site per machine at SITE_ROOT (/Home/Site), auto-created — no
// name, no docroot config. Responses carry our hostname so the client can
// label this pubkey.

import { stat as vfsStat, list as vfsList } from "../vfs/index.js";
import { KIND_INFO, KIND_GET, KIND_POST, MAX_BYTES, PROTOCOL_VERSION } from "./protocol.js";
import { getActions } from "./lobby.js";
import { SITE_ROOT, getWebIdentity, getServingEnabledSync } from "./config.js";
import { renderPage } from "./render.js";

let started = false;

export function start() {
  if (started) return;
  const actions = getActions();
  if (!actions) return;
  actions.recvReq(handleRequest);
  started = true;
}

export function stop() {
  started = false;
}

// Core request logic — returns a response object. Shared by the wire
// handler (handleRequest) and the in-process loopback (handleLocal), so a
// peer's request and your own self-request run the exact same path.
async function serve(payload) {
  if (!payload || payload.v !== PROTOCOL_VERSION) return { ok: false, error: "EPROTO" };
  if (!getServingEnabledSync()) return { ok: false, error: "EDISABLED" };
  switch (payload.kind) {
    case KIND_INFO:
      return doInfo();
    case KIND_GET:
      return servePage(payload.path, { query: payload.query || {}, method: "GET", post: {} });
    case KIND_POST:
      return servePage(payload.path, { query: {}, method: "POST", post: payload.body || {} });
    default:
      return { ok: false, error: "EINVAL" };
  }
}

async function handleRequest(payload, peerId) {
  const actions = getActions();
  if (!actions) return;
  const reqId = payload && payload.reqId;
  if (!reqId) return;
  let resp;
  try {
    resp = await serve(payload);
  } catch (e) {
    console.warn("[net-web/host] handler threw:", e);
    resp = { ok: false, error: "EINTERNAL" };
  }
  try {
    actions.sendResp({ ...resp, v: PROTOCOL_VERSION, reqId }, peerId);
  } catch (e) {
    console.warn("[net-web/host] resp send failed:", e);
  }
}

// Site-relative path → cleaned '/...'; rejects `..` escapes. '' / '/' map
// to the site root.
function normalizeRel(p) {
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

// Pages = the markdown-ish records directly in the site root (flat site
// in v1). Returned paths are site-relative.
async function listPages(root) {
  let entries = [];
  try {
    entries = await vfsList(root);
  } catch {
    return [];
  }
  return entries
    .filter((e) => e.type === "webpage" || e.type === "note")
    .map((e) => ({ name: e.name, path: "/" + e.name }));
}

function pickHome(pages) {
  const idx = pages.find((p) => /^\/index(\.\w+)?$/i.test(p.path));
  return idx ? idx.path : pages[0] ? pages[0].path : null;
}

async function doInfo() {
  const { hostname } = await getWebIdentity();
  const pages = await listPages(SITE_ROOT);
  return { ok: true, data: { hostname, home: pickHome(pages), pages } };
}

// Render the page at relPath with the request context (query / method /
// post). Shared by GET and POST — the only difference is what data the
// page's scripts see (POST carries a body; GET doesn't), so a reload (GET,
// no body) re-runs read-only and never repeats a POST's mutation.
async function servePage(relPath, reqCtx) {
  let rel = normalizeRel(relPath);
  if (rel == null) return { ok: false, error: "EINVAL" };
  if (rel === "/") {
    const home = pickHome(await listPages(SITE_ROOT));
    if (!home) return { ok: false, error: "ENOENT" };
    rel = home;
  }
  const full = SITE_ROOT + rel;
  let rec;
  try {
    rec = await vfsStat(full);
  } catch {
    return { ok: false, error: "ENOENT" };
  }
  if (!rec || (rec.type !== "webpage" && rec.type !== "note"))
    return { ok: false, error: "ENOENT" };

  const body = typeof rec.body === "string" ? rec.body : "";
  let rendered;
  try {
    rendered = await renderPage(body, { path: rel, ...reqCtx });
  } catch (e) {
    console.warn("[net-web/host] render failed:", e);
    rendered = body;
  }
  if (typeof rendered === "string" && rendered.length > MAX_BYTES) {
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
