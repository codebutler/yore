// Net-fs host. Receives `nfsReq` from peers, queries the local VFS
// under /Home, sends `nfsResp` back. Enforces the security policy:
//
// • list/stat/read: anywhere under /Home — EXCEPT /Home/Drop Box,
//   which is opaque to remote viewers (returns empty list / ENOENT).
//   /Home/Trash is also hidden (it's owner-private).
// • write: ONLY under /Home/Drop Box/<filename>, new files only,
//   ≤ MAX_BYTES, basename sanitized.
//
// All paths in the wire protocol are remote-relative — the host's
// /Home is the peer-visible root. So `/Documents` over the wire maps
// to the host's `/Home/Documents` locally.

import {
  list as vfsList,
  stat as vfsStat,
  write as vfsWrite,
  isWritablePath,
} from '../vfs/index.js';
import {
  KIND_LIST, KIND_STAT, KIND_READ, KIND_WRITE,
  MAX_BYTES, DROP_BOX, PROTOCOL_VERSION,
} from './protocol.js';
import { getActions } from './lobby.js';

const HOME = '/Home';
const HIDDEN_PREFIXES = ['/Trash'];   // remote-relative

let started = false;
let unsubReq = null;

export function start() {
  if (started) return;
  const actions = getActions();
  if (!actions) return;
  actions.recvReq(handleRequest);
  started = true;
}

export function stop() {
  started = false;
  // Trystero's makeAction doesn't expose an unbind; the lobby tearing
  // down the room invalidates the handlers, so we just flip the flag.
}

async function handleRequest(payload, peerId) {
  const actions = getActions();
  if (!actions) return;
  const reqId = payload && payload.reqId;
  if (!reqId) return;
  const respond = (resp) => {
    try { actions.sendResp({ ...resp, v: PROTOCOL_VERSION, reqId }, peerId); }
    catch (e) { console.warn('[net-fs/host] resp send failed:', e); }
  };
  try {
    if (!payload || payload.v !== PROTOCOL_VERSION) {
      return respond({ ok: false, error: 'EPROTO' });
    }
    const remotePath = normalizeRemote(payload.path);
    if (remotePath == null) return respond({ ok: false, error: 'EINVAL' });

    switch (payload.kind) {
      case KIND_LIST:  return respond(await doList(remotePath));
      case KIND_STAT:  return respond(await doStat(remotePath));
      case KIND_READ:  return respond(await doRead(remotePath));
      case KIND_WRITE: return respond(await doWrite(remotePath, payload.payload));
      default:         return respond({ ok: false, error: 'EINVAL' });
    }
  } catch (e) {
    console.warn('[net-fs/host] handler threw:', e);
    respond({ ok: false, error: 'EINTERNAL' });
  }
}

// Strip /.. segments, reject leading non-slash. Returns null if invalid.
function normalizeRemote(p) {
  if (typeof p !== 'string') return null;
  if (!p.startsWith('/')) return null;
  const out = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') return null;
    out.push(seg);
  }
  return '/' + out.join('/');
}

function toLocal(remotePath) {
  return remotePath === '/' ? HOME : HOME + remotePath;
}

function isHidden(remotePath) {
  for (const pfx of HIDDEN_PREFIXES) {
    if (remotePath === pfx || remotePath.startsWith(pfx + '/')) return true;
  }
  return false;
}

function isDropBox(remotePath) {
  return remotePath === DROP_BOX;
}
function isInsideDropBox(remotePath) {
  // Strictly deeper than Drop Box itself. Drop Box (the folder) IS
  // listable so peers can see they have a destination to drop into;
  // its contents are not.
  return remotePath.startsWith(DROP_BOX + '/');
}

function dropBoxFolderEntry() {
  return { name: 'Drop Box', type: 'folder', path: DROP_BOX, modifiedAt: 0 };
}

function sanitizeEntry(e, prefixLen) {
  // Strip local-only fields; convert local path back to remote-relative.
  // prefixLen is HOME.length so paths under /Home become /...
  const out = {
    name: e.name,
    type: e.type,
    path: e.path.slice(prefixLen) || '/',
    modifiedAt: e.modifiedAt,
  };
  if (e.icon) out.icon = e.icon;
  if (e.creator) out.creator = e.creator;
  // For aliases, drop the target — it's a local path that has no meaning
  // off-host. Display as a folder-ish entry instead.
  return out;
}

async function doList(remotePath) {
  if (isHidden(remotePath)) return { ok: false, error: 'ENOENT' };
  // Drop Box contents are opaque to the network — pretend it's empty
  // even though there may be files in it locally.
  if (isDropBox(remotePath) || isInsideDropBox(remotePath)) return { ok: true, data: [] };
  let entries;
  try {
    entries = await vfsList(toLocal(remotePath));
  } catch (e) {
    return { ok: false, error: 'ENOENT' };
  }
  // Hide /Home/Trash entirely. Drop Box stays in the listing (so peers
  // see they have a destination); contents are gated by isDropBox above.
  const filtered = entries.filter((e) => !isHidden(e.path.slice(HOME.length)));
  return { ok: true, data: filtered.map((e) => sanitizeEntry(e, HOME.length)) };
}

async function doStat(remotePath) {
  if (isHidden(remotePath)) return { ok: false, error: 'ENOENT' };
  if (isDropBox(remotePath)) return { ok: true, data: dropBoxFolderEntry() };
  if (isInsideDropBox(remotePath)) return { ok: false, error: 'ENOENT' };
  let s;
  try { s = await vfsStat(toLocal(remotePath)); }
  catch { return { ok: false, error: 'ENOENT' }; }
  if (!s) return { ok: false, error: 'ENOENT' };
  return { ok: true, data: sanitizeEntry(s, HOME.length) };
}

async function doRead(remotePath) {
  if (isHidden(remotePath) || isInsideDropBox(remotePath)) {
    return { ok: false, error: 'ENOENT' };
  }
  // Reading the Drop Box folder itself — return the folder entry (no body).
  if (isDropBox(remotePath)) return { ok: true, data: dropBoxFolderEntry() };
  let s;
  try { s = await vfsStat(toLocal(remotePath)); }
  catch { return { ok: false, error: 'ENOENT' }; }
  if (!s) return { ok: false, error: 'ENOENT' };
  // Cap body size. Doc bodies are utf-8 strings; image bodies are
  // data:image/png;base64,… strings. Either way, .length is an OK
  // approximation for the wire-size guard.
  const body = s.body;
  if (typeof body === 'string' && body.length > MAX_BYTES) {
    return { ok: false, error: 'ETOOBIG' };
  }
  return {
    ok: true,
    data: {
      ...sanitizeEntry(s, HOME.length),
      body: body ?? null,
      // Pass through fields apps rely on (Player reads `file` URL paths).
      ...(s.file ? { file: s.file } : {}),
      ...(s.target ? { target: s.target } : {}),
    },
  };
}

async function doWrite(remotePath, recordPayload) {
  // Writes are scoped to /Drop Box/<filename>. No subfolders, no
  // overwrite, sanitized basename.
  if (!isInsideDropBox(remotePath) || remotePath === DROP_BOX) {
    return { ok: false, error: 'EROFS' };
  }
  // Must be exactly one segment past Drop Box.
  const rel = remotePath.slice(DROP_BOX.length + 1); // after "/Drop Box/"
  if (!rel || rel.includes('/')) return { ok: false, error: 'EROFS' };
  if (rel === '..' || rel === '.') return { ok: false, error: 'EINVAL' };

  const localPath = toLocal(remotePath);
  // Defense in depth: confirm the VFS agrees this is writable.
  if (!isWritablePath(localPath)) return { ok: false, error: 'EROFS' };

  if (!recordPayload || typeof recordPayload !== 'object') {
    return { ok: false, error: 'EINVAL' };
  }
  const body = recordPayload.body;
  if (typeof body === 'string' && body.length > MAX_BYTES) {
    return { ok: false, error: 'ETOOBIG' };
  }

  // No overwrite: refuse if something already exists at that path. The
  // sender can retry with a different name.
  try {
    const existing = await vfsStat(localPath);
    if (existing) return { ok: false, error: 'EEXIST' };
  } catch {}

  const record = {
    type: typeof recordPayload.type === 'string' ? recordPayload.type : 'doc',
    body: body ?? '',
  };
  if (typeof recordPayload.creator === 'string') record.creator = recordPayload.creator;

  try {
    await vfsWrite(localPath, record);
    return { ok: true, data: { path: remotePath } };
  } catch (e) {
    console.warn('[net-fs/host] write failed:', e);
    return { ok: false, error: e && e.code ? e.code : 'EINTERNAL' };
  }
}
