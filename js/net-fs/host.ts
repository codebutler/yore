// Net-fs host. Receives `nfsReq` from peers, queries the local VFS
// under /Home, sends `nfsResp` back. Enforces the security policy:
//
// • Only paths under one of the configured shared folders are visible.
//   The root listing returns the shared folders themselves; non-shared
//   paths are ENOENT to peers.
// • Writes are accepted only one segment deep inside a shared folder
//   (no subfolders, no overwrite), sanitized basename, ≤ MAX_BYTES.
//
// All paths in the wire protocol are remote-relative — the host's
// /Home is the peer-visible root. So `/Shared` over the wire maps to
// the host's `/Home/Shared` locally.

import {
  list as vfsList,
  stat as vfsStat,
  write as vfsWrite,
  isWritablePath,
} from "../vfs/index.js";
import {
  KIND_LIST,
  KIND_STAT,
  KIND_READ,
  KIND_WRITE,
  MAX_BYTES,
  PROTOCOL_VERSION,
} from "./protocol.js";
import { getActions } from "./lobby.js";
import { getSharedPaths, getSharingEnabled } from "./identity.js";

const HOME = "/Home";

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
  // Trystero's makeAction doesn't expose an unbind; the lobby tearing
  // down the room invalidates the handlers, so we just flip the flag.
}

async function handleRequest(
  payload: { reqId: any; v: number; path: any; kind: any; payload: any },
  peerId: any,
) {
  const actions = getActions();
  if (!actions) return;
  const reqId = payload && payload.reqId;
  if (!reqId) return;
  const respond = (
    resp:
      | { ok: boolean; data: any; error?: undefined }
      | { ok: boolean; error: any; data?: undefined },
  ) => {
    try {
      actions.sendResp({ ...resp, v: PROTOCOL_VERSION, reqId }, peerId);
    } catch (e) {
      console.warn("[net-fs/host] resp send failed:", e);
    }
  };
  try {
    if (!payload || payload.v !== PROTOCOL_VERSION) {
      return respond({ ok: false, error: "EPROTO" });
    }
    if (!(await getSharingEnabled())) {
      // Service disabled — every request is denied. We still respond so
      // the peer's UI sees a definitive error instead of timing out.
      return respond({ ok: false, error: "EOFFLINE" });
    }
    const remotePath = normalizeRemote(payload.path);
    if (remotePath == null) return respond({ ok: false, error: "EINVAL" });

    const shared = await getSharedPaths();

    switch (payload.kind) {
      case KIND_LIST:
        return respond(await doList(remotePath, shared));
      case KIND_STAT:
        return respond(await doStat(remotePath, shared));
      case KIND_READ:
        return respond(await doRead(remotePath, shared));
      case KIND_WRITE:
        return respond(await doWrite(remotePath, payload.payload, shared));
      default:
        return respond({ ok: false, error: "EINVAL" });
    }
  } catch (e) {
    console.warn("[net-fs/host] handler threw:", e);
    respond({ ok: false, error: "EINTERNAL" });
  }
}

// Strip /.. segments, reject leading non-slash. Returns null if invalid.
function normalizeRemote(p: string) {
  if (typeof p !== "string") return null;
  if (!p.startsWith("/")) return null;
  const out = [];
  for (const seg of p.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") return null;
    out.push(seg);
  }
  return "/" + out.join("/");
}

function toLocal(remotePath: string) {
  return remotePath === "/" ? HOME : HOME + remotePath;
}

// At-or-under one of the shared roots.
function isVisible(remotePath: string, shared: any) {
  for (const sp of shared) {
    if (remotePath === sp || remotePath.startsWith(sp + "/")) return true;
  }
  return false;
}

// Inside a shared root (strictly deeper than the shared folder itself).
// Returns the matching shared root, or null.
function sharedParentOf(remotePath: string, shared: any) {
  for (const sp of shared) {
    if (remotePath.startsWith(sp + "/")) return sp;
  }
  return null;
}

function sanitizeEntry(
  e: { name: any; type: any; path: string; modifiedAt: any; icon?: any; creator?: any },
  prefixLen: number,
) {
  // Strip local-only fields; convert local path back to remote-relative.
  // prefixLen is HOME.length so paths under /Home become /...
  const out: { name: any; type: any; path: string; modifiedAt: any; icon?: any; creator?: any } = {
    name: e.name,
    type: e.type,
    path: e.path.slice(prefixLen) || "/",
    modifiedAt: e.modifiedAt,
  };
  if (e.icon) out.icon = e.icon;
  if (e.creator) out.creator = e.creator;
  return out;
}

async function doList(remotePath: string, shared: any) {
  // Root: synthesize a listing from the shared roots themselves.
  if (remotePath === "/") {
    const out = [];
    for (const sp of shared) {
      try {
        const s = await vfsStat(toLocal(sp));
        if (s && s.type === "folder") out.push(sanitizeEntry(s, HOME.length));
      } catch {
        /* skip missing */
      }
    }
    return { ok: true, data: out };
  }
  if (!isVisible(remotePath, shared)) return { ok: false, error: "ENOENT" };
  let entries;
  try {
    entries = await vfsList(toLocal(remotePath));
  } catch {
    return { ok: false, error: "ENOENT" };
  }
  return { ok: true, data: entries.map((e: any) => sanitizeEntry(e, HOME.length)) };
}

async function doStat(remotePath: string, shared: any) {
  if (remotePath === "/") {
    return { ok: true, data: { name: "", type: "folder", path: "/", modifiedAt: 0 } };
  }
  if (!isVisible(remotePath, shared)) return { ok: false, error: "ENOENT" };
  let s;
  try {
    s = await vfsStat(toLocal(remotePath));
  } catch {
    return { ok: false, error: "ENOENT" };
  }
  if (!s) return { ok: false, error: "ENOENT" };
  return { ok: true, data: sanitizeEntry(s, HOME.length) };
}

async function doRead(remotePath: string, shared: any) {
  if (!isVisible(remotePath, shared)) return { ok: false, error: "ENOENT" };
  let s;
  try {
    s = await vfsStat(toLocal(remotePath));
  } catch {
    return { ok: false, error: "ENOENT" };
  }
  if (!s) return { ok: false, error: "ENOENT" };
  // Cap body size. Doc bodies are utf-8 strings; image bodies are
  // data:image/png;base64,… strings. Either way, .length is an OK
  // approximation for the wire-size guard.
  const body = s.body;
  if (typeof body === "string" && body.length > MAX_BYTES) {
    return { ok: false, error: "ETOOBIG" };
  }
  return {
    ok: true,
    data: {
      ...sanitizeEntry(s, HOME.length),
      body: body ?? null,
      // Pass through fields apps rely on (Amp reads `file` URL paths).
      ...(s.file ? { file: s.file } : {}),
      ...(s.target ? { target: s.target } : {}),
    },
  };
}

async function doWrite(
  remotePath: string,
  recordPayload: { body: any; type: any; creator: any },
  shared: any,
) {
  // Writes are scoped to <sharedRoot>/<filename>. No subfolders, no
  // overwrite, sanitized basename.
  const parent = sharedParentOf(remotePath, shared);
  if (!parent) return { ok: false, error: "EROFS" };
  const rel = remotePath.slice(parent.length + 1);
  if (!rel || rel.includes("/")) return { ok: false, error: "EROFS" };
  if (rel === ".." || rel === ".") return { ok: false, error: "EINVAL" };

  const localPath = toLocal(remotePath);
  // Defense in depth: confirm the VFS agrees this is writable.
  if (!isWritablePath(localPath)) return { ok: false, error: "EROFS" };

  if (!recordPayload || typeof recordPayload !== "object") {
    return { ok: false, error: "EINVAL" };
  }
  const body = recordPayload.body;
  if (typeof body === "string" && body.length > MAX_BYTES) {
    return { ok: false, error: "ETOOBIG" };
  }

  // No overwrite: refuse if something already exists at that path. The
  // sender can retry with a different name.
  try {
    const existing = await vfsStat(localPath);
    if (existing) return { ok: false, error: "EEXIST" };
  } catch {}

  const record: { type: string; body: any; creator?: string } = {
    type: typeof recordPayload.type === "string" ? recordPayload.type : "page",
    body: body ?? "",
  };
  if (typeof recordPayload.creator === "string") record.creator = recordPayload.creator;

  try {
    await vfsWrite(localPath, record);
    return { ok: true, data: { path: remotePath } };
  } catch (e) {
    console.warn("[net-fs/host] write failed:", e);
    const code = e && typeof e === "object" && "code" in e ? (e as { code: string }).code : null;
    return { ok: false, error: code ?? "EINTERNAL" };
  }
}
