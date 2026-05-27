// Net-web host. Receives `webReq` from peers, serves pages out of the
// configured site root, and sends `webResp` back. Security policy:
//
// • Only files at or under the site root are reachable; the path is
//   site-relative (the site root is the peer-visible '/').
// • Page bodies are run through the PHP-style renderer (render.js) before
//   sending, so script source never leaves this machine.
// • No writes — the web protocol is read-only over the wire.
//
// Requests are refused (EOFFLINE) when serving is disabled or no site
// root is configured.

import { stat as vfsStat, list as vfsList } from '../vfs/index.js';
import { KIND_INFO, KIND_GET, MAX_BYTES, PROTOCOL_VERSION } from './protocol.js';
import { getActions } from './lobby.js';
import { getSiteRoot, getSiteName, getServingEnabled } from './config.js';
import { renderPage } from './render.js';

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

async function handleRequest(payload, peerId) {
  const actions = getActions();
  if (!actions) return;
  const reqId = payload && payload.reqId;
  if (!reqId) return;
  const respond = (resp) => {
    try { actions.sendResp({ ...resp, v: PROTOCOL_VERSION, reqId }, peerId); }
    catch (e) { console.warn('[net-web/host] resp send failed:', e); }
  };
  try {
    if (!payload || payload.v !== PROTOCOL_VERSION) return respond({ ok: false, error: 'EPROTO' });
    if (!(await getServingEnabled())) return respond({ ok: false, error: 'EOFFLINE' });
    const root = await getSiteRoot();
    if (!root) return respond({ ok: false, error: 'EOFFLINE' });

    switch (payload.kind) {
      case KIND_INFO: return respond(await doInfo(root));
      case KIND_GET:  return respond(await doGet(root, payload.path, payload.query));
      default:        return respond({ ok: false, error: 'EINVAL' });
    }
  } catch (e) {
    console.warn('[net-web/host] handler threw:', e);
    respond({ ok: false, error: 'EINTERNAL' });
  }
}

// Site-relative path → cleaned '/...'; rejects `..` escapes. '' / '/' map
// to the site root.
function normalizeRel(p) {
  if (typeof p !== 'string' || p === '') return '/';
  if (!p.startsWith('/')) p = '/' + p;
  const out = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') return null;
    out.push(seg);
  }
  return '/' + out.join('/');
}

// Pages = the markdown-ish records directly in the site root (flat site
// in v1). Returned paths are site-relative.
async function listPages(root) {
  let entries = [];
  try { entries = await vfsList(root); } catch { return []; }
  return entries
    .filter((e) => e.type === 'webpage' || e.type === 'note')
    .map((e) => ({ name: e.name, path: '/' + e.name }));
}

function pickHome(pages) {
  const idx = pages.find((p) => /^\/index(\.\w+)?$/i.test(p.path));
  return idx ? idx.path : (pages[0] ? pages[0].path : null);
}

async function doInfo(root) {
  const siteName = (await getSiteName()) || '';
  const pages = await listPages(root);
  return { ok: true, data: { siteName, home: pickHome(pages), pages } };
}

async function doGet(root, relPath, query) {
  let rel = normalizeRel(relPath);
  if (rel == null) return { ok: false, error: 'EINVAL' };
  if (rel === '/') {
    const home = pickHome(await listPages(root));
    if (!home) return { ok: false, error: 'ENOENT' };
    rel = home;
  }
  const full = root + rel;
  let rec;
  try { rec = await vfsStat(full); }
  catch { return { ok: false, error: 'ENOENT' }; }
  if (!rec || (rec.type !== 'webpage' && rec.type !== 'note')) return { ok: false, error: 'ENOENT' };

  const body = typeof rec.body === 'string' ? rec.body : '';
  let rendered;
  try { rendered = await renderPage(body, { path: rel, query: query || {} }); }
  catch (e) { console.warn('[net-web/host] render failed:', e); rendered = body; }
  if (typeof rendered === 'string' && rendered.length > MAX_BYTES) {
    return { ok: false, error: 'ETOOBIG' };
  }
  return { ok: true, data: { type: 'webpage', name: rec.name, path: rel, body: rendered } };
}
