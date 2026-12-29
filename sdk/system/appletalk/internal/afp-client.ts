// Common AFP client session contract and path-based operations shared by both
// EtherTalk Phase 2 (`AfpSession` over aftertalk.wasm) and AFP-over-TCP/DSI
// (`DsiAfpSession` over vnet TCP sockets).
//
// Pure & headless-importable: no DOM, no worker globals, no storage.

import { YoreError } from "../../../std/errors.ts";
import {
  ACCESS,
  AFP_ERR,
  AfpError,
  MAX_TRANSFER,
  UAM,
  bestPasswordUam,
  uamCode,
  type AfpEntry,
  type OpenedVolume,
  type ServerInfo,
  type ServerVolume,
  type UamCode,
} from "./afp.ts";
import { macNameForSegment, macRomanBytes, segmentForMacName } from "./names.ts";
import { STATUS } from "./records.ts";

/** AFP root directory ID (Inside AppleTalk ch. 13). */
export const AFP_ROOT_DIR_ID = 2;

const ENUM_PAGE = 64;
const MAX_LISTING = 4096;
const WRITE_CHUNK = 256 * 1024;
const MAX_DELETE_ITEMS = 2000;

/** Transport-agnostic AFP client session (implemented by AfpSession & DsiAfpSession). */
export interface AfpClientSession {
  readonly info: ServerInfo;
  readonly closed: boolean;
  login(uam: UamCode, user: string, password: Uint8Array): Promise<void>;
  volumes(): Promise<ServerVolume[]>;
  openVolume(name: string, password: Uint8Array | null): Promise<OpenedVolume>;
  closeVolume(volume: number): Promise<void>;
  enumerate(volume: number, dir: number, start: number, max: number): Promise<AfpEntry[]>;
  getInfo(volume: number, dir: number, name: string): Promise<AfpEntry>;
  forkOpen(
    volume: number,
    dir: number,
    name: string,
    rsrc: boolean,
    access: number,
  ): Promise<{ fork: number; length: number }>;
  forkRead(fork: number, offset: number, length: number): Promise<Uint8Array>;
  forkWrite(fork: number, offset: number, bytes: Uint8Array): Promise<number>;
  forkSetLength(fork: number, length: number): Promise<void>;
  forkFlush(fork: number): Promise<void>;
  forkClose(fork: number): Promise<void>;
  createFile(volume: number, dir: number, name: string): Promise<void>;
  createDir(volume: number, dir: number, name: string): Promise<number>;
  deleteItem(volume: number, dir: number, name: string): Promise<void>;
  renameItem(volume: number, dir: number, name: string, to: string): Promise<void>;
  move(
    volume: number,
    fromDir: number,
    name: string,
    toDir: number,
    newName: string,
  ): Promise<void>;
  disconnect(): Promise<void>;
}

/** Credentials for an AFP login. */
export interface AfpCredentials {
  readonly user?: string;
  readonly password?: string;
  readonly volumePassword?: string;
}

/** Parsed AFP target string. */
export type ParsedAfpTarget =
  | { readonly transport: "dsi"; readonly host: string; readonly port: number }
  | {
      readonly transport: "appletalk";
      readonly kind: "address";
      readonly net: number;
      readonly node: number;
      readonly socket: number | null;
    }
  | { readonly transport: "appletalk"; readonly kind: "name"; readonly name: string };

const IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const ATALK_ADDR_RE = /^(\d{1,5})\.(\d{1,3})(?::(\d{1,3}))?$/;

/**
 * Parses a user-entered target into either an AFP-over-TCP (DSI) endpoint or
 * an AppleTalk EtherTalk target (explicit `net.node[:socket]` or NBP name).
 *
 * Examples:
 * - `"Quadra 650"` → AppleTalk NBP name
 * - `"65280.129"` or `"65280.129:250"` → AppleTalk address
 * - `"10.0.2.15"` or `"10.0.2.15:548"` → DSI TCP
 * - `"tcp:myserver:548"` or `"afp://10.0.2.15"` → DSI TCP
 */
export function parseAfpTarget(raw: string): ParsedAfpTarget {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error("Empty server target");

  if (/^tcp:/i.test(trimmed)) {
    const rest = trimmed.slice(4);
    const { host, port } = splitHostPort(rest, 548);
    return { transport: "dsi", host, port };
  }

  if (/^afp:\/\//i.test(trimmed)) {
    const rest = trimmed.slice(6);
    const slash = rest.indexOf("/");
    const authority = slash >= 0 ? rest.slice(0, slash) : rest;
    const at = authority.lastIndexOf("@");
    const hostPort = at >= 0 ? authority.slice(at + 1) : authority;
    const { host, port } = splitHostPort(hostPort, 548);
    return { transport: "dsi", host, port };
  }

  // Bracketed IPv6 or explicit IPv4[:port] → DSI
  if (trimmed.startsWith("[")) {
    const { host, port } = splitHostPort(trimmed, 548);
    return { transport: "dsi", host, port };
  }
  const colonIdx = trimmed.lastIndexOf(":");
  if (colonIdx > 0 && !trimmed.includes(" ")) {
    const left = trimmed.slice(0, colonIdx);
    const right = trimmed.slice(colonIdx + 1);
    if (IPV4_RE.test(left) && /^\d+$/.test(right)) {
      const port = Number.parseInt(right, 10);
      if (port > 0 && port <= 65535) return { transport: "dsi", host: left, port };
    }
  }
  if (IPV4_RE.test(trimmed)) {
    return { transport: "dsi", host: trimmed, port: 548 };
  }

  const atalk = ATALK_ADDR_RE.exec(trimmed);
  if (atalk) {
    const net = Number.parseInt(atalk[1] ?? "0", 10);
    const node = Number.parseInt(atalk[2] ?? "0", 10);
    const sock = atalk[3] !== undefined ? Number.parseInt(atalk[3], 10) : null;
    if (net <= 65535 && node <= 254 && (sock === null || (sock >= 1 && sock <= 254))) {
      return { transport: "appletalk", kind: "address", net, node, socket: sock };
    }
  }

  return { transport: "appletalk", kind: "name", name: trimmed };
}

function splitHostPort(input: string, defaultPort: number): { host: string; port: number } {
  const s = input.trim();
  if (!s) throw new Error("Missing host");
  if (s.startsWith("[")) {
    const end = s.indexOf("]");
    if (end < 0) throw new Error(`Invalid IPv6 host: ${input}`);
    const host = s.slice(1, end);
    const rest = s.slice(end + 1);
    if (!rest) return { host, port: defaultPort };
    if (!rest.startsWith(":")) throw new Error(`Invalid host:port: ${input}`);
    const port = Number.parseInt(rest.slice(1), 10);
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new Error(`Invalid port in ${input}`);
    return { host, port };
  }
  const colon = s.lastIndexOf(":");
  if (colon > 0 && s.indexOf(":") === colon) {
    const port = Number.parseInt(s.slice(colon + 1), 10);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) {
      return { host: s.slice(0, colon), port };
    }
  }
  return { host: s, port: defaultPort };
}

/** Converts an AFP error into a YoreError with a standard POSIX-style code. */
export function afpToYoreError(error: unknown, fallback = "EIO"): YoreError {
  if (error instanceof YoreError) return error as YoreError;
  if (error instanceof AfpError) {
    const code =
      (
        {
          [AFP_ERR.objectNotFound]: "ENOENT",
          [AFP_ERR.accessDenied]: "EACCES",
          [AFP_ERR.objectLocked]: "EACCES",
          [AFP_ERR.objectExists]: "EEXIST",
          [AFP_ERR.dirNotEmpty]: "ENOTEMPTY",
          [AFP_ERR.diskFull]: "ENOSPC",
          [AFP_ERR.volLocked]: "EROFS",
          [AFP_ERR.fileBusy]: "EBUSY",
          [AFP_ERR.objectTypeErr]: "ENOTDIR",
          [AFP_ERR.userNotAuth]: "EACCES",
          [STATUS.timedOut]: "ETIMEDOUT",
          [STATUS.sessionLost]: "EOFFLINE",
          [STATUS.noSession]: "EOFFLINE",
        } as Record<number, string>
      )[error.status] ?? fallback;
    return new YoreError(error.message, code);
  }
  return new YoreError(error instanceof Error ? error.message : String(error), fallback);
}

/** Authenticates an AFP session using guest or registered user credentials. */
export async function loginAfpSession(
  session: AfpClientSession,
  creds?: AfpCredentials,
): Promise<void> {
  const user = creds?.user?.trim() ?? "";
  if (!user) {
    const supportsGuest =
      session.info.uams.length === 0 || session.info.uams.some((u) => uamCode(u) === UAM.guest);
    if (!supportsGuest) {
      throw new YoreError("This server requires a user name and password.", "EACCES");
    }
    await session.login(UAM.guest, "", new Uint8Array(0));
    return;
  }
  const uam = bestPasswordUam(session.info.uams);
  if (uam === null) {
    throw new YoreError("This server does not support password sign-in.", "EACCES");
  }
  const pwBytes = macRomanBytes(creds?.password ?? "");
  if (pwBytes === null || pwBytes.length > 8) {
    throw new YoreError("Classic AFP passwords must be at most 8 Mac Roman characters.", "EINVAL");
  }
  await session.login(uam, user, pwBytes);
}

/** Splits a normalized POSIX path (`/foo/bar`) into non-empty path segments. */
export function splitPosixPath(sub: string): string[] {
  const out: string[] = [];
  for (const part of sub.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out;
}

/** Converts a POSIX segment to an AFP Mac name (`:` → `/`). */
export function toAfpSegment(segment: string): string {
  const mac = macNameForSegment(segment);
  if (!mac) throw new YoreError(`Invalid Mac file name: ${segment}`, "EINVAL");
  return mac;
}

/** Converts an AFP Mac name to a POSIX segment (`/` → `:`). */
export function fromAfpSegment(name: string): string {
  return segmentForMacName(name);
}

/** Walks from the AFP volume root (dirID 2) to resolve `(parentDirId, macName, entry)`. */
export async function resolveAfpPath(
  session: AfpClientSession,
  volId: number,
  sub: string,
): Promise<{ parentId: number; macName: string; entry: AfpEntry }> {
  const parts = splitPosixPath(sub);
  if (parts.length === 0) {
    const root = await session.getInfo(volId, AFP_ROOT_DIR_ID, "");
    return { parentId: AFP_ROOT_DIR_ID, macName: "", entry: root };
  }
  let dirId = AFP_ROOT_DIR_ID;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i];
    if (seg === undefined) break;
    const entry = await session.getInfo(volId, dirId, toAfpSegment(seg));
    if (!entry.dir) throw new YoreError(`Not a directory: ${sub}`, "ENOTDIR");
    dirId = entry.nodeId;
  }
  const leaf = parts[parts.length - 1] ?? "";
  const macName = toAfpSegment(leaf);
  const entry = await session.getInfo(volId, dirId, macName);
  return { parentId: dirId, macName, entry };
}

/** Resolves the parent directory ID and leaf Mac name for a path that may not exist yet. */
export async function resolveAfpParent(
  session: AfpClientSession,
  volId: number,
  sub: string,
): Promise<{ parentId: number; macName: string }> {
  const parts = splitPosixPath(sub);
  if (parts.length === 0) throw new YoreError("Invalid empty path", "EINVAL");
  let dirId = AFP_ROOT_DIR_ID;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i];
    if (seg === undefined) break;
    const entry = await session.getInfo(volId, dirId, toAfpSegment(seg));
    if (!entry.dir) throw new YoreError(`Not a directory: ${sub}`, "ENOTDIR");
    dirId = entry.nodeId;
  }
  const leaf = parts[parts.length - 1] ?? "";
  return { parentId: dirId, macName: toAfpSegment(leaf) };
}

/** Lists every entry in an AFP directory (paged up to MAX_LISTING). */
export async function listAfpDir(
  session: AfpClientSession,
  volId: number,
  dirId: number,
): Promise<AfpEntry[]> {
  const out: AfpEntry[] = [];
  let start = 1;
  while (out.length < MAX_LISTING) {
    const page = await session.enumerate(volId, dirId, start, ENUM_PAGE);
    if (page.length === 0) break;
    for (const item of page) {
      out.push(item);
      if (out.length >= MAX_LISTING) break;
    }
    if (page.length < ENUM_PAGE) break;
    start += page.length;
  }
  return out;
}

/** Reads the entire data fork (or resource fork when `rsrc` is true) of an AFP file. */
export async function readAfpFork(
  session: AfpClientSession,
  volId: number,
  dirId: number,
  macName: string,
  rsrc = false,
): Promise<Uint8Array> {
  const { fork, length } = await session.forkOpen(volId, dirId, macName, rsrc, ACCESS.read);
  try {
    if (length === 0) return new Uint8Array(0);
    const out = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
      const want = Math.min(MAX_TRANSFER, length - offset);
      const chunk = await session.forkRead(fork, offset, want);
      if (chunk.length === 0) break;
      out.set(chunk.subarray(0, Math.min(chunk.length, length - offset)), offset);
      offset += chunk.length;
    }
    return offset === length ? out : out.subarray(0, offset);
  } finally {
    await session.forkClose(fork).catch(() => {});
  }
}

/** Creates (if needed) and overwrites the data fork of an AFP file. */
export async function writeAfpDataFork(
  session: AfpClientSession,
  volId: number,
  dirId: number,
  macName: string,
  bytes: Uint8Array,
): Promise<void> {
  let created = false;
  try {
    await session.createFile(volId, dirId, macName);
    created = true;
  } catch (error) {
    if (!(error instanceof AfpError && error.status === AFP_ERR.objectExists)) throw error;
  }
  const { fork } = await session.forkOpen(volId, dirId, macName, false, ACCESS.readWrite);
  try {
    await session.forkSetLength(fork, 0);
    let offset = 0;
    while (offset < bytes.length) {
      const end = Math.min(bytes.length, offset + WRITE_CHUNK);
      const slice = bytes.subarray(offset, end);
      const written = await session.forkWrite(fork, offset, slice);
      if (written <= 0) throw new YoreError("Short write to AFP fork", "EIO");
      offset += written;
    }
    await session.forkFlush(fork);
  } catch (error) {
    await session.forkClose(fork).catch(() => {});
    if (created) await session.deleteItem(volId, dirId, macName).catch(() => {});
    throw error;
  }
  await session.forkClose(fork);
}

/** Recursively removes a file or directory on an AFP volume (bounded). */
export async function deleteAfpTree(
  session: AfpClientSession,
  volId: number,
  parentId: number,
  macName: string,
  entry: AfpEntry,
  budget = { remaining: MAX_DELETE_ITEMS },
): Promise<void> {
  if (budget.remaining <= 0) throw new YoreError("Too many items to delete", "EIO");
  budget.remaining--;
  if (entry.dir) {
    const kids = await listAfpDir(session, volId, entry.nodeId);
    for (const kid of kids) {
      await deleteAfpTree(session, volId, entry.nodeId, kid.name, kid, budget);
    }
  }
  await session.deleteItem(volId, parentId, macName);
}
