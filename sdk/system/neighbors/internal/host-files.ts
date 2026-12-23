// What a neighbor may see of this computer's files, and leave in them: the
// answers to its requests, from the files alone. Who asked, and whether
// anything is shared at all, is host.ts's.
import { base64ToBytes, bytesToBase64 } from "../../../std/internal/base64.ts";
import {
  folder,
  isWritablePath,
  list as vfsList,
  move as vfsMove,
  remove as vfsRemove,
  stat as vfsStat,
  write as vfsWrite,
  writeBlob,
} from "../../files.ts";
import type { FileIcon } from "../../files/internal/entries.ts";
import { isFileInside } from "../../files/internal/files-binding.ts";
import { toVfsIcon } from "../../files/internal/icons.ts";
import { mimeForName } from "../../files/internal/mime.ts";
import { openReadSource } from "../../files/internal/open-read-source.ts";
import {
  KIND_BYTES,
  KIND_LIST,
  KIND_READ,
  KIND_STAT,
  KIND_WRITE,
  MAX_BYTES,
  MAX_PART_BYTES,
} from "./protocol.ts";
import { isInside, sharedTarget, webAddress, wordsIn } from "./remote-content.ts";

// The peer-visible root, asked at call time (the filesystem binds later).
export function home(): string {
  return folder("home");
}

// Remote-relative shared-folder paths (getSharedPaths()'s resolved set).
export type SharedPaths = string[];

export type HostResp = { ok: true; data: unknown } | { ok: false; error: string };

// A userFS record as returned by vfs stat/list (see sdk/system/files/internal/user-fs.js's
// "Record shape" comment) — only the fields this module reads/forwards.
interface FileEntry {
  name: string;
  type: string;
  path: string;
  modifiedAt: number;
  icon?: unknown;
  creator?: string;
  size?: number;
  mime?: unknown;
  body?: unknown;
  target?: unknown;
}

interface SanitizedEntry {
  name: string;
  type: string;
  path: string;
  modifiedAt: number;
  size?: number;
  icon?: FileIcon;
  creator?: string;
}

/** The answer to a request about files, or null for one that is none. */
export async function answerFiles(
  kind: unknown,
  remotePath: string,
  payload: unknown,
  shared: SharedPaths,
): Promise<HostResp | null> {
  switch (kind) {
    case KIND_LIST:
      return doList(remotePath, shared);
    case KIND_STAT:
      return doStat(remotePath, shared);
    case KIND_READ:
      return doRead(remotePath, shared);
    case KIND_BYTES:
      return doBytes(remotePath, payload, shared);
    case KIND_WRITE:
      return doWrite(remotePath, payload, shared);
    default:
      return null;
  }
}

// Strip /.. segments, reject leading non-slash. Returns null if invalid.
export function normalizeRemote(p: unknown) {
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
  return remotePath === "/" ? home() : home() + remotePath;
}

// At-or-under one of the shared roots.
export function isVisible(remotePath: string, shared: SharedPaths) {
  return isInside(remotePath, shared);
}

// Visible, and still inside the shared folder once links are followed: a
// link in it to somewhere else shares nothing.
export async function isShared(remotePath: string, shared: SharedPaths): Promise<boolean> {
  const root = shared.find((sp) => isInside(remotePath, [sp]));
  return root !== undefined && (await isFileInside(toLocal(remotePath), toLocal(root)));
}

// Inside a shared root (strictly deeper than the shared folder itself).
// Returns the matching shared root, or null.
function sharedParentOf(remotePath: string, shared: SharedPaths) {
  for (const sp of shared) {
    if (remotePath.startsWith(sp + "/")) return sp;
  }
  return null;
}

export function sanitizeEntry(e: FileEntry, prefixLen: number): SanitizedEntry {
  // Strip local-only fields; convert local path back to remote-relative.
  // prefixLen is home().length so paths under the home folder become /...
  const out: SanitizedEntry = {
    name: e.name,
    type: e.type,
    path: e.path.slice(prefixLen) || "/",
    modifiedAt: e.modifiedAt,
  };
  if (typeof e.size === "number") out.size = e.size;
  // The files service gives every icon as `{ base, inside? }`.
  const icon = toVfsIcon(e.icon);
  if (icon) out.icon = icon;
  if (e.creator) out.creator = e.creator;
  return out;
}

async function doList(remotePath: string, shared: SharedPaths): Promise<HostResp> {
  // Root: synthesize a listing from the shared roots themselves.
  if (remotePath === "/") {
    const out: SanitizedEntry[] = [];
    for (const sp of shared) {
      try {
        const s = (await vfsStat(toLocal(sp))) as FileEntry | null;
        if (s && s.type === "folder") out.push(sanitizeEntry(s, home().length));
      } catch {
        /* skip missing */
      }
    }
    return { ok: true, data: out };
  }
  if (!(await isShared(remotePath, shared))) return { ok: false, error: "ENOENT" };
  let entries: FileEntry[];
  try {
    entries = (await vfsList(toLocal(remotePath))) as FileEntry[];
  } catch {
    return { ok: false, error: "ENOENT" };
  }
  const kept = await Promise.all(
    entries.map(async (e) => ((await isShared(e.path.slice(home().length), shared)) ? e : null)),
  );
  return {
    ok: true,
    data: kept.filter((e) => e !== null).map((e) => sanitizeEntry(e, home().length)),
  };
}

async function doStat(remotePath: string, shared: SharedPaths): Promise<HostResp> {
  if (remotePath === "/") {
    return { ok: true, data: { name: "", type: "folder", path: "/", modifiedAt: 0 } };
  }
  if (!(await isShared(remotePath, shared))) return { ok: false, error: "ENOENT" };
  let s: FileEntry | null;
  try {
    s = (await vfsStat(toLocal(remotePath))) as FileEntry | null;
  } catch {
    return { ok: false, error: "ENOENT" };
  }
  if (!s) return { ok: false, error: "ENOENT" };
  return { ok: true, data: sanitizeEntry(s, home().length) };
}

/** What an alias or a shortcut points at, as a neighbor may know it: a web
 *  address, or a place in the shared folders. */
function targetThere({ type, target }: FileEntry, shared: SharedPaths): string | null {
  const inHome = typeof target === "string" && target.startsWith(home() + "/");
  if (!inHome) return webAddress(type, target);
  return sharedTarget({ type, target: target.slice(home().length) }, shared);
}

async function doRead(remotePath: string, shared: SharedPaths): Promise<HostResp> {
  if (!(await isShared(remotePath, shared))) return { ok: false, error: "ENOENT" };
  let s: FileEntry | null;
  try {
    s = (await vfsStat(toLocal(remotePath))) as FileEntry | null;
  } catch {
    return { ok: false, error: "ENOENT" };
  }
  if (!s) return { ok: false, error: "ENOENT" };
  // Cap body size. Doc bodies are utf-8 strings; image bodies are
  // data:image/png;base64,… strings. Either way, .length is an OK
  // approximation for the wire-size guard.
  let body = s.body;
  let words = typeof body === "string" && s.type !== "image";
  // A file kept as bytes, or one that came with Yore: words go as they are,
  // the rest as a data URL.
  if (body == null && s.type !== "folder" && !s.target) {
    const stored = await readPart(s.path, 0, MAX_BYTES, (size) => (size * 4) / 3 <= MAX_BYTES);
    if (!stored.bytes) return { ok: false, error: "ETOOBIG" };
    const mime = (typeof s.mime === "string" && s.mime) || stored.type || mimeForName(s.name);
    const text = wordsIn(stored.bytes, s.type, mime);
    if (text !== null) {
      body = text;
      words = true;
    } else body = `data:${mime};base64,${bytesToBase64(stored.bytes)}`;
  }
  if (typeof body === "string" && body.length > MAX_BYTES) {
    return { ok: false, error: "ETOOBIG" };
  }
  const target = targetThere(s, shared);
  return {
    ok: true,
    data: {
      ...sanitizeEntry(s, home().length),
      body: body ?? null,
      // Or words that look like a data URL would be taken for one.
      ...(words ? { text: true } : {}),
      ...(target === null ? {} : { target }),
    },
  };
}

// Part of a file, for a peer that needs no more of it (the start, which tells
// its type) or reads it as one.
async function doBytes(remotePath: string, asked: unknown, shared: SharedPaths): Promise<HostResp> {
  const { at, count } = (asked && typeof asked === "object" ? asked : {}) as {
    at?: unknown;
    count?: unknown;
  };
  if (
    typeof at !== "number" ||
    !Number.isSafeInteger(at) ||
    at < 0 ||
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    count > MAX_PART_BYTES
  )
    return { ok: false, error: "EINVAL" };
  if (!(await isShared(remotePath, shared))) return { ok: false, error: "ENOENT" };
  const entry = (await vfsStat(toLocal(remotePath)).catch(() => null)) as FileEntry | null;
  if (!entry) return { ok: false, error: "ENOENT" };
  if (entry.type === "folder") return { ok: false, error: "EISDIR" };
  const { bytes, size } = await readPart(entry.path, at, count);
  return { ok: true, data: { bytes: bytesToBase64(bytes ?? new Uint8Array()), size } };
}

/** Up to `count` bytes of a file from `at`, and what it says of itself: it is
 *  not read whole for them. No bytes when `fits` refuses its size. */
async function readPart(
  path: string,
  at: number,
  count: number,
  fits: (size: number) => boolean = () => true,
): Promise<{ bytes: Uint8Array | null; size: number; type: string }> {
  const source = await openReadSource(path);
  const { size } = source;
  if (source instanceof Blob) {
    const part = source.slice(at, at + count);
    const bytes = fits(size) ? new Uint8Array(await part.arrayBuffer()) : null;
    return { bytes, size, type: source.type };
  }
  try {
    if (!fits(size)) return { bytes: null, size, type: "" };
    // A reader may give less than it is asked for.
    const parts: Uint8Array[] = [];
    let got = 0;
    for (const most = Math.min(count, size - at); got < most; ) {
      const part = await source.read(at + got, most - got);
      if (!part.length) break;
      parts.push(part);
      got += part.length;
    }
    return {
      bytes: new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer()),
      size,
      type: "",
    };
  } finally {
    await source.close();
  }
}

/** What is no file: a neighbor may leave none of these. */
const NOT_FILES = new Set([
  "folder",
  "alias",
  "shortcut",
  "app",
  "game",
  "wallpaper",
  "saver",
  "screensaver",
]);

async function doWrite(
  remotePath: string,
  recordPayload: unknown,
  shared: SharedPaths,
): Promise<HostResp> {
  // Writes are scoped to <sharedRoot>/<filename>. No subfolders, no
  // overwrite, sanitized basename.
  const parent = sharedParentOf(remotePath, shared);
  if (!parent) return { ok: false, error: "EROFS" };
  const rel = remotePath.slice(parent.length + 1);
  if (!rel || rel.includes("/")) return { ok: false, error: "EROFS" };
  if (rel === ".." || rel === ".") return { ok: false, error: "EINVAL" };

  const localPath = toLocal(remotePath);
  if (!(await isFileInside(localPath, toLocal(parent)))) return { ok: false, error: "EROFS" };
  // Defense in depth: confirm the VFS agrees this is writable.
  if (!isWritablePath(localPath)) return { ok: false, error: "EROFS" };

  if (!recordPayload || typeof recordPayload !== "object") {
    return { ok: false, error: "EINVAL" };
  }
  // Untrusted wire payload — narrow field-by-field rather than trusting shape.
  const rp = recordPayload as { body?: unknown; type?: unknown; creator?: unknown };
  const body = rp.body;
  if (typeof body === "string" && body.length > MAX_BYTES) {
    return { ok: false, error: "ETOOBIG" };
  }

  // No overwrite: refuse if something already exists at that path. The
  // sender can retry with a different name.
  try {
    const existing = await vfsStat(localPath);
    if (existing) return { ok: false, error: "EEXIST" };
  } catch {}

  const type = typeof rp.type === "string" ? rp.type : "page";
  if (NOT_FILES.has(type)) return { ok: false, error: "EINVAL" };
  // A peer's body is inline text; anything else is not a note it can send.
  if (body != null && typeof body !== "string") return { ok: false, error: "EINVAL" };
  const record: { type: string; body: string; creator?: string } = {
    type,
    body: body ?? "",
  };
  if (typeof rp.creator === "string") record.creator = rp.creator;

  // It is given its name only once it is whole, and only while nothing else has
  // that name: whatever took it since the look above is not written over.
  const extension = /\.[^./]{1,16}$/.exec(rel)?.[0] ?? "";
  const whole = `${toLocal(parent)}/.yore-write-${crypto.randomUUID()}${extension}`;
  try {
    // A file that is no text comes as a data URL, and is written as the bytes.
    const data = record.type === "file" ? /^data:[^,]*;base64,(.*)$/s.exec(record.body) : null;
    if (data?.[1] !== undefined) await writeBlob(whole, base64ToBytes(data[1]));
    else await vfsWrite(whole, record);
    await vfsMove(whole, localPath);
    return { ok: true, data: { path: remotePath } };
  } catch (e) {
    await vfsRemove(whole).catch(() => undefined);
    const code = e && typeof e === "object" && "code" in e ? (e as { code: string }).code : null;
    if (code !== "EEXIST") console.warn("[net-fs/host] write failed:", e);
    return { ok: false, error: code ?? "EINTERNAL" };
  }
}
