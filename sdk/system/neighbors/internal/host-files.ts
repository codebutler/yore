// What a neighbor may see of this computer's files, and leave in them: the
// answers to its requests, from the files alone. Who asked, and whether
// anything is shared at all, is host.ts's.
import { base64ToBytes, bytesToBase64 } from "../../../std/internal/base64.ts";
import {
  folder,
  isWritablePath,
  list as vfsList,
  move as vfsMove,
  readBlob,
  remove as vfsRemove,
  stat as vfsStat,
  write as vfsWrite,
} from "../../files.ts";
import type { FileIcon } from "../../files/internal/entries.ts";
import { isFileInside, realPathOf } from "../../files/internal/files-binding.ts";
import { mayServe } from "../../sharing/internal/where-it-leads.ts";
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
  MAX_LABEL,
  MAX_PART_BYTES,
} from "./protocol.ts";
import { isInside, NOT_FILES, sharedTarget, webAddress, wordsIn } from "./remote-content.ts";
import type { Share } from "./strangers.ts";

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

/** Who sends a new file. */
export interface Sender {
  /** Room for so many bytes; null for somebody who is known here. */
  room(bytes: number): Promise<Share | null>;
  /** Makes an empty file, which they may still fill in pieces: a program often
   *  makes a file first. Returns its id. */
  makeEmpty(localPath: string, file: { type: string; creator?: string }): Promise<string>;
}

/** The answer to a request about files, or null for one that is none. */
export async function answerFiles(
  kind: unknown,
  remotePath: string,
  payload: unknown,
  shared: SharedPaths,
  from: Sender,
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
      return doWrite(remotePath, payload, shared, from);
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

export function toLocal(remotePath: string) {
  return remotePath === "/" ? home() : home() + remotePath;
}

/** Whether a name on the way has a dot at its start: programs keep passwords
 *  and keys in such files, and whoever shares a folder does not see them in it. */
const isHidden = (path: string) => path.includes("/.");

/** At or under one of the shared roots, and not hidden. */
export function isVisible(remotePath: string, shared: SharedPaths) {
  return isInside(remotePath, shared) && !isHidden(remotePath);
}

/** Whether what is at `path` is really in the shared folder `root`, and no link
 *  to a hidden file of it. One that is not there yet is where its folder is. */
async function isOpenIn(path: string, root: string): Promise<boolean> {
  if (!(await isFileInside(path, root))) return false;
  try {
    const [real, top] = await Promise.all([realPathOf(path), realPathOf(root)]);
    return top !== null && (real === null || !isHidden(real.slice(top.length)));
  } catch {
    return false;
  }
}

// Visible, and still inside the shared folder once links are followed: a
// link in it to somewhere else shares nothing. The folder itself is asked about
// each time, too: what it was a link to when it was shared may be another now.
export async function isShared(remotePath: string, shared: SharedPaths): Promise<boolean> {
  return (await servedRoot(remotePath, shared)) !== null;
}

/** The shared folder that what is at `remotePath` is served from; null when it
 *  is not. */
async function servedRoot(remotePath: string, shared: SharedPaths): Promise<string | null> {
  const root = shared.find((sp) => isVisible(remotePath, [sp]));
  if (root === undefined || !(await mayServe(toLocal(root)))) return null;
  return (await isOpenIn(toLocal(remotePath), toLocal(root))) ? toLocal(root) : null;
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
        if (!(await mayServe(toLocal(sp)))) continue;
        const s = (await vfsStat(toLocal(sp))) as FileEntry | null;
        if (s && s.type === "folder") out.push(sanitizeEntry(s, home().length));
      } catch {
        /* skip missing */
      }
    }
    return { ok: true, data: out };
  }
  const root = await servedRoot(remotePath, shared);
  if (root === null) return { ok: false, error: "ENOENT" };
  let entries: FileEntry[];
  try {
    entries = (await vfsList(toLocal(remotePath))) as FileEntry[];
  } catch {
    return { ok: false, error: "ENOENT" };
  }
  const kept = await Promise.all(
    entries.map(async (e) =>
      !isHidden(`/${e.name}`) && (await isOpenIn(e.path, root)) ? e : null,
    ),
  );
  return {
    ok: true,
    data: kept.filter((e) => e !== null).map((e) => sanitizeEntry(e, home().length)),
  };
}

export async function doStat(remotePath: string, shared: SharedPaths): Promise<HostResp> {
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
  const there = sharedTarget({ type, target: target.slice(home().length) }, shared);
  return there !== null && isHidden(there) ? null : there;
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
  const { modifiedAt } = entry;
  return { ok: true, data: { bytes: bytesToBase64(bytes ?? new Uint8Array()), size, modifiedAt } };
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

/** Why a neighbor may not make a file at `remotePath`, or null. Writes are
 *  scoped to <sharedRoot>/<filename>: no subfolders, sanitized basename. */
export async function refusedThere(
  remotePath: string,
  shared: SharedPaths,
): Promise<string | null> {
  const parent = sharedParentOf(remotePath, shared);
  if (!parent) return "EROFS";
  const rel = remotePath.slice(parent.length + 1);
  if (!rel || rel.includes("/")) return "EROFS";
  if (rel === ".." || rel === ".") return "EINVAL";
  if (rel.length > MAX_LABEL) return "ENAMETOOLONG";
  // They would not see it, nor would the user here.
  if (isHidden(remotePath)) return "EROFS";
  const localPath = toLocal(remotePath);
  if (!(await mayServe(toLocal(parent)))) return "EROFS";
  if (!(await isOpenIn(localPath, toLocal(parent)))) return "EROFS";
  // Defense in depth: confirm the VFS agrees this is writable.
  return isWritablePath(localPath) ? null : "EROFS";
}

export function failed(what: string, error: unknown): HostResp {
  const code = error && typeof error === "object" && "code" in error ? error.code : null;
  if (typeof code === "string") return { ok: false, error: code };
  console.warn(`[net-fs/host] ${what} failed:`, error);
  return { ok: false, error: "EINTERNAL" };
}

async function doWrite(
  remotePath: string,
  recordPayload: unknown,
  shared: SharedPaths,
  from: Sender,
): Promise<HostResp> {
  const refused = await refusedThere(remotePath, shared);
  if (refused) return { ok: false, error: refused };
  const localPath = toLocal(remotePath);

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

  // A peer's body is inline text; anything else is not a note it can send.
  if (body != null && typeof body !== "string") return { ok: false, error: "EINVAL" };
  for (const label of [rp.type, rp.creator])
    if (typeof label === "string" && label.length > MAX_LABEL)
      return { ok: false, error: "EINVAL" };
  const type = typeof rp.type === "string" ? rp.type : "page";
  if (NOT_FILES.has(type)) return { ok: false, error: "EINVAL" };
  const says = { type, ...(typeof rp.creator === "string" ? { creator: rp.creator } : {}) };

  let share: Share | null = null;
  try {
    const bytes = new TextEncoder().encode(body ?? "").length;
    share = await from.room(bytes);
    const id = body ? await writeNew(localPath, says, body) : await from.makeEmpty(localPath, says);
    if (id) await share?.kept(id, localPath, bytes);
    const { size } = await readBlob(localPath);
    return { ok: true, data: { path: remotePath, size } };
  } catch (error) {
    return failed("write", error);
  } finally {
    share?.free();
  }
}

/** Writes a new file and returns its id. It is given its name only once it is
 *  whole, and only while nothing else has that name. */
async function writeNew(
  localPath: string,
  says: { type: string; creator?: string },
  body: string,
): Promise<string | undefined> {
  const slash = localPath.lastIndexOf("/");
  const extension = /\.[^./]{1,16}$/.exec(localPath)?.[0] ?? "";
  const whole = `${localPath.slice(0, slash)}/.yore-write-${crypto.randomUUID()}${extension}`;
  // A file that is no text comes as a data URL, and is written as the bytes.
  const data = says.type === "file" ? /^data:[^,]*;base64,(.*)$/s.exec(body)?.[1] : undefined;
  try {
    if (data === undefined) await vfsWrite(whole, { ...says, body });
    else {
      const bytes = base64ToBytes(data);
      const mime = mimeForName(localPath.slice(slash + 1));
      const blob = new Blob([bytes], { type: mime });
      await vfsWrite(whole, { ...says, blob, mime, size: bytes.length });
    }
    return (await vfsMove(whole, localPath)).id;
  } catch (error) {
    await vfsRemove(whole).catch(() => undefined);
    throw error;
  }
}
