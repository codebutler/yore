// AFP-over-TCP / DSI (Data Stream Interface, TCP port 548) client transport.
// Runs over Yore's virtual TCP/IP stack (`vnet.hostConnect` → `HostSocket`)
// and implements the exact same `AfpClientSession` interface as `AfpSession`,
// allowing AfterTalk, YoreFS mounts, and the `aft` CLI to speak to TCP/DSI AFP
// servers (Netatalk, macOS File Sharing, Classic Mac OS 9 AFP-over-TCP) on the
// virtual network in addition to EtherTalk Phase 2.
//
// Pure & headless-importable: tested directly over an in-memory HostSocket in
// `dsi.test.ts` with no browser APIs.

import type { HostSocket } from "../../../platform/sockets.ts";
import { YoreError } from "../../../std/errors.ts";
import {
  AFP_ERR,
  AfpError,
  NEVER,
  UAM,
  type AfpEntry,
  type OpenedVolume,
  type ServerInfo,
  type ServerVolume,
  type UamCode,
} from "./afp.ts";
import type { AfpClientSession } from "./afp-client.ts";
import { macRomanBytes } from "./names.ts";
import { OP } from "./records.ts";

// DSI header constants (16 bytes, big-endian)
const DSI_HEADER_LEN = 16;
const DSI_FLAG_REQUEST = 0x00;
const DSI_FLAG_REPLY = 0x01;

export const DSI_CMD = {
  closeSession: 1,
  command: 2,
  getStatus: 3,
  openSession: 4,
  tickle: 5,
  write: 6,
  attention: 8,
} as const;

// AFP command opcodes (Inside AppleTalk / AFP 2.x–3.x)
export const AFP_CMD = {
  closeDir: 2,
  closeFork: 4,
  closeVol: 2,
  createDir: 6,
  createFile: 7,
  delete: 8,
  enumerate: 9,
  flushFork: 11,
  getFileDirParms: 34,
  getSrvrParms: 16,
  login: 18,
  logout: 20,
  moveAndRename: 23,
  openFork: 26,
  openVol: 24,
  read: 27,
  rename: 28,
  setForkParms: 31,
  write: 33,
} as const;

// File / Directory bitmaps for FPEnumerate & FPGetFileDirParms (AFP 2.x)
const FILE_BITMAP =
  (1 << 0) | // Attributes
  (1 << 1) | // ParentDirID
  (1 << 2) | // CreateDate
  (1 << 3) | // ModDate
  (1 << 4) | // BackupDate
  (1 << 5) | // FinderInfo
  (1 << 6) | // LongName
  (1 << 8) | // NodeID
  (1 << 9) | // DataForkLen
  (1 << 10); // RsrcForkLen

const DIR_BITMAP =
  (1 << 0) | // Attributes
  (1 << 1) | // ParentDirID
  (1 << 2) | // CreateDate
  (1 << 3) | // ModDate
  (1 << 4) | // BackupDate
  (1 << 5) | // FinderInfo
  (1 << 6) | // LongName
  (1 << 8) | // NodeID
  (1 << 9) | // OffspringCount
  (1 << 10) | // OwnerID
  (1 << 11) | // GroupID
  (1 << 12); // AccessRights

const VOL_BITMAP =
  (1 << 0) | // Attributes
  (1 << 1) | // Signature
  (1 << 2) | // CreateDate
  (1 << 3) | // ModDate
  (1 << 4) | // BackupDate
  (1 << 5) | // VolumeID
  (1 << 6) | // BytesFree
  (1 << 7); // BytesTotal

const DSI_TIMEOUT_MS = 15_000;
const decoder = new TextDecoder("latin1");
const encoder = new TextEncoder();

/** Decoded DSI packet frame. */
export interface DsiPacket {
  readonly flags: number;
  readonly command: number;
  readonly requestId: number;
  readonly errorCode: number;
  readonly payload: Uint8Array;
}

/** Encodes a 16-byte DSI header + payload. */
export function encodeDsiPacket(
  flags: number,
  command: number,
  requestId: number,
  errorOrOffset: number,
  payload: Uint8Array = new Uint8Array(0),
): Uint8Array {
  const out = new Uint8Array(DSI_HEADER_LEN + payload.length);
  const view = new DataView(out.buffer);
  out[0] = flags & 0xff;
  out[1] = command & 0xff;
  view.setUint16(2, requestId & 0xffff, false);
  view.setInt32(4, errorOrOffset, false);
  view.setUint32(8, payload.length >>> 0, false);
  view.setUint32(12, 0, false);
  out.set(payload, DSI_HEADER_LEN);
  return out;
}

/** Incremental DSI TCP stream parser. */
export class DsiFramer {
  #buf = new Uint8Array(0);

  push(chunk: Uint8Array): DsiPacket[] {
    if (chunk.length === 0) return [];
    const next = new Uint8Array(this.#buf.length + chunk.length);
    next.set(this.#buf, 0);
    next.set(chunk, this.#buf.length);
    this.#buf = next;

    const packets: DsiPacket[] = [];
    while (this.#buf.length >= DSI_HEADER_LEN) {
      const view = new DataView(this.#buf.buffer, this.#buf.byteOffset, this.#buf.byteLength);
      const flags = this.#buf[0] ?? 0;
      const command = this.#buf[1] ?? 0;
      const requestId = view.getUint16(2, false);
      const errorCode = view.getInt32(4, false);
      const totalLen = view.getUint32(8, false);
      if (this.#buf.length < DSI_HEADER_LEN + totalLen) break;
      const payload = this.#buf.slice(DSI_HEADER_LEN, DSI_HEADER_LEN + totalLen);
      this.#buf = this.#buf.slice(DSI_HEADER_LEN + totalLen);
      packets.push({ flags, command, requestId, errorCode, payload });
    }
    return packets;
  }
}

function readPascalString(bytes: Uint8Array, offset: number): { value: string; next: number } {
  if (offset >= bytes.length) return { value: "", next: bytes.length };
  const len = bytes[offset] ?? 0;
  const end = Math.min(bytes.length, offset + 1 + len);
  return { value: decoder.decode(bytes.subarray(offset + 1, end)), next: end };
}

function writePascalString(text: string): Uint8Array {
  const raw = macRomanBytes(text) ?? encoder.encode(text);
  const len = Math.min(255, raw.length);
  const out = new Uint8Array(1 + len);
  out[0] = len;
  out.set(raw.subarray(0, len), 1);
  return out;
}

function writePathName(macName: string): Uint8Array {
  // PathType 2 = LongName (Mac Roman pascal string)
  const pstr = writePascalString(macName);
  const out = new Uint8Array(1 + pstr.length);
  out[0] = 2;
  out.set(pstr, 1);
  return out;
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Parses an AFP FPGetSrvrInfo reply block (used by DSIGetStatus). */
export function parseSrvrInfo(payload: Uint8Array): ServerInfo {
  if (payload.length < 10) {
    return { name: "", machine: "", versions: [], uams: [] };
  }
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  const machineOff = view.getUint16(0, false);
  const afpVersOff = view.getUint16(2, false);
  const uamsOff = view.getUint16(4, false);
  const name = readPascalString(payload, 10).value;
  const machine = machineOff > 0 ? readPascalString(payload, machineOff).value : "";

  const versions: string[] = [];
  if (afpVersOff > 0 && afpVersOff < payload.length) {
    const count = payload[afpVersOff] ?? 0;
    let at = afpVersOff + 1;
    for (let i = 0; i < count && at < payload.length; i++) {
      const s = readPascalString(payload, at);
      versions.push(s.value);
      at = s.next;
    }
  }

  const uams: string[] = [];
  if (uamsOff > 0 && uamsOff < payload.length) {
    const count = payload[uamsOff] ?? 0;
    let at = uamsOff + 1;
    for (let i = 0; i < count && at < payload.length; i++) {
      const s = readPascalString(payload, at);
      uams.push(s.value);
      at = s.next;
    }
  }

  return { name, machine, versions, uams };
}

function parseEntryParams(
  bytes: Uint8Array,
  start: number,
  isDir: boolean,
  bitmap: number,
): AfpEntry {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = start;
  let attributes = 0;
  let parentId = 2;
  let created = NEVER;
  let modified = NEVER;
  let backup = NEVER;
  let finderInfo = new Uint8Array(32);
  let longNameOff = 0;
  let nodeId = 0;
  let dataLength = 0;
  let rsrcLength = 0;
  let offspring = 0;
  let accessRights = 0;

  if (bitmap & (1 << 0)) {
    attributes = view.getUint16(at, false);
    at += 2;
  }
  if (bitmap & (1 << 1)) {
    parentId = view.getUint32(at, false);
    at += 4;
  }
  if (bitmap & (1 << 2)) {
    created = view.getInt32(at, false);
    at += 4;
  }
  if (bitmap & (1 << 3)) {
    modified = view.getInt32(at, false);
    at += 4;
  }
  if (bitmap & (1 << 4)) {
    backup = view.getInt32(at, false);
    at += 4;
  }
  if (bitmap & (1 << 5)) {
    finderInfo = bytes.slice(at, at + 32);
    at += 32;
  }
  if (bitmap & (1 << 6)) {
    longNameOff = view.getUint16(at, false);
    at += 2;
  }
  if (bitmap & (1 << 7)) {
    at += 2; // ShortName offset
  }
  if (bitmap & (1 << 8)) {
    nodeId = view.getUint32(at, false);
    at += 4;
  }
  if (isDir) {
    if (bitmap & (1 << 9)) {
      offspring = view.getUint16(at, false);
      at += 2;
    }
    if (bitmap & (1 << 10)) at += 4; // OwnerID
    if (bitmap & (1 << 11)) at += 4; // GroupID
    if (bitmap & (1 << 12)) {
      accessRights = view.getUint32(at, false);
      at += 4;
    }
  } else {
    if (bitmap & (1 << 9)) {
      dataLength = view.getUint32(at, false);
      at += 4;
    }
    if (bitmap & (1 << 10)) {
      rsrcLength = view.getUint32(at, false);
      at += 4;
    }
  }

  const name = longNameOff > 0 ? readPascalString(bytes, start + longNameOff).value : "";
  return {
    nodeId,
    parentId,
    dir: isDir,
    attributes,
    created,
    modified,
    backup,
    finderInfo,
    dataLength,
    rsrcLength,
    offspring,
    accessRights,
    name,
  };
}

/** Queries an AFP-over-TCP server's status block without opening a session. */
export async function dsiGetServerInfo(socket: HostSocket): Promise<ServerInfo> {
  const client = new DsiTransport(socket);
  try {
    const reply = await client.request(DSI_CMD.getStatus, new Uint8Array(0));
    return parseSrvrInfo(reply.payload);
  } finally {
    client.close();
  }
}

class DsiTransport {
  readonly #socket: HostSocket;
  readonly #framer = new DsiFramer();
  readonly #pending = new Map<
    number,
    { resolve: (pkt: DsiPacket) => void; reject: (err: Error) => void; timer: unknown }
  >();
  #nextId = 1;
  #closed = false;

  constructor(socket: HostSocket) {
    this.#socket = socket;
    socket.onData = (chunk) => {
      for (const pkt of this.#framer.push(chunk)) {
        if (pkt.flags === DSI_FLAG_REQUEST && pkt.command === DSI_CMD.tickle) {
          // Reply to server tickles so idle sessions stay alive.
          socket.send(encodeDsiPacket(DSI_FLAG_REPLY, DSI_CMD.tickle, pkt.requestId, 0));
          continue;
        }
        if (pkt.flags === DSI_FLAG_REPLY) {
          const waiter = this.#pending.get(pkt.requestId);
          if (waiter) {
            this.#pending.delete(pkt.requestId);
            clearTimeout(waiter.timer as ReturnType<typeof setTimeout>);
            waiter.resolve(pkt);
          }
        }
      }
    };
    socket.onClose = () => {
      this.#failAll(new YoreError("AFP/TCP connection closed.", "EOFFLINE"));
    };
  }

  get closed(): boolean {
    return this.#closed;
  }

  request(command: number, payload: Uint8Array, errorOrOffset = 0): Promise<DsiPacket> {
    if (this.#closed)
      return Promise.reject(new YoreError("AFP/TCP connection closed.", "EOFFLINE"));
    const id = this.#nextId;
    this.#nextId = (this.#nextId % 0xffff) + 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new YoreError("AFP/TCP request timed out.", "ETIMEDOUT"));
      }, DSI_TIMEOUT_MS);
      this.#pending.set(id, { resolve, reject, timer });
      this.#socket.send(encodeDsiPacket(DSI_FLAG_REQUEST, command, id, errorOrOffset, payload));
    });
  }

  close(): void {
    if (this.#closed) return;
    this.#failAll(new YoreError("AFP/TCP connection closed.", "EOFFLINE"));
    this.#socket.close();
  }

  #failAll(err: Error): void {
    this.#closed = true;
    for (const waiter of this.#pending.values()) {
      clearTimeout(waiter.timer as ReturnType<typeof setTimeout>);
      waiter.reject(err);
    }
    this.#pending.clear();
  }
}

/** Live AFP-over-TCP (DSI) session implementing `AfpClientSession`. */
export class DsiAfpSession implements AfpClientSession {
  readonly info: ServerInfo;
  readonly #transport: DsiTransport;
  #serverTime = 0;

  private constructor(transport: DsiTransport, info: ServerInfo) {
    this.#transport = transport;
    this.info = info;
  }

  /** Connects a DSI session on an already-opened TCP `HostSocket`. */
  static async open(socket: HostSocket): Promise<DsiAfpSession> {
    const transport = new DsiTransport(socket);
    try {
      const statusReply = await transport.request(DSI_CMD.getStatus, new Uint8Array(0));
      const info = parseSrvrInfo(statusReply.payload);
      // DSIOpenSession with option 1 (AttentionQuantum = 1024)
      const opt = new Uint8Array([1, 4, 0, 0, 4, 0]);
      const openReply = await transport.request(DSI_CMD.openSession, opt);
      if (openReply.errorCode !== 0) {
        throw new AfpError(OP.clientConnect, openReply.errorCode, "DSIOpenSession rejected");
      }
      return new DsiAfpSession(transport, info);
    } catch (error) {
      transport.close();
      throw error;
    }
  }

  get closed(): boolean {
    return this.#transport.closed;
  }

  async #afpCommand(op: number, body: Uint8Array): Promise<Uint8Array> {
    const reply = await this.#transport.request(DSI_CMD.command, body);
    if (reply.errorCode !== 0) throw new AfpError(op, reply.errorCode, "");
    return reply.payload;
  }

  async #afpWrite(op: number, header: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
    const reply = await this.#transport.request(
      DSI_CMD.write,
      concatBytes(header, data),
      header.length,
    );
    if (reply.errorCode !== 0) throw new AfpError(op, reply.errorCode, "");
    return reply.payload;
  }

  async login(uam: UamCode, user: string, password: Uint8Array): Promise<void> {
    const version =
      this.info.versions.find((v) => v === "AFP2.2" || v === "AFPX03" || v === "AFP3.1") ??
      this.info.versions[0] ??
      "AFP2.2";
    const uamName =
      uam === UAM.guest ? "No User Authent" : uam === UAM.cleartext ? "Cleartxt passwrd" : null;
    if (!uamName) {
      throw new AfpError(OP.clientLogin, AFP_ERR.badUAM, "DSI supports Guest or Cleartxt passwrd");
    }
    const parts: Uint8Array[] = [
      Uint8Array.of(AFP_CMD.login),
      writePascalString(version),
      writePascalString(uamName),
    ];
    if (uam === UAM.cleartext) {
      const userP = writePascalString(user);
      const needsPad = (1 + userP.length) % 2 !== 0; // pad so password starts on even offset? AFP pads user string to even length
      const pw = new Uint8Array(8);
      pw.set(password.subarray(0, 8));
      parts.push(userP);
      if (needsPad) parts.push(Uint8Array.of(0));
      parts.push(pw);
    }
    await this.#afpCommand(OP.clientLogin, concatBytes(...parts));
  }

  async volumes(): Promise<ServerVolume[]> {
    const reply = await this.#afpCommand(OP.clientVolumes, Uint8Array.of(AFP_CMD.getSrvrParms, 0));
    if (reply.length < 5) return [];
    const view = new DataView(reply.buffer, reply.byteOffset, reply.byteLength);
    this.#serverTime = view.getInt32(0, false);
    const count = reply[4] ?? 0;
    let at = 5;
    const out: ServerVolume[] = [];
    for (let i = 0; i < count && at < reply.length; i++) {
      const flags = reply[at++] ?? 0;
      const name = readPascalString(reply, at);
      at = name.next;
      out.push({ name: name.value, hasPassword: (flags & 0x80) !== 0 });
    }
    return out;
  }

  async openVolume(name: string, password: Uint8Array | null): Promise<OpenedVolume> {
    const head = new Uint8Array(4);
    const hv = new DataView(head.buffer);
    head[0] = AFP_CMD.openVol;
    head[1] = 0;
    hv.setUint16(2, VOL_BITMAP, false);
    const nameP = writePascalString(name);
    const parts: Uint8Array[] = [head, nameP];
    if (password && password.length > 0) {
      if ((head.length + nameP.length) % 2 !== 0) parts.push(Uint8Array.of(0));
      const pw = new Uint8Array(8);
      pw.set(password.subarray(0, 8));
      parts.push(pw);
    }
    const reply = await this.#afpCommand(OP.clientOpenVolumeRef, concatBytes(...parts));
    const view = new DataView(reply.buffer, reply.byteOffset, reply.byteLength);
    // Reply: bitmap(2), attributes(2), sig(2), created(4), mod(4), backup(4), volId(2), free(4), total(4)
    const attributes = view.getUint16(2, false);
    const id = view.getUint16(18, false);
    const bytesFree = view.getUint32(20, false);
    const bytesTotal = view.getUint32(24, false);
    return {
      id,
      readOnly: (attributes & 1) === 1,
      hasPassword: (attributes & 2) === 2,
      bytesFree,
      bytesTotal,
      serverTime: this.#serverTime,
    };
  }

  async closeVolume(volume: number): Promise<void> {
    const body = new Uint8Array(4);
    body[0] = AFP_CMD.closeVol;
    new DataView(body.buffer).setUint16(2, volume, false);
    await this.#afpCommand(OP.clientCloseVolume, body);
  }

  async enumerate(volume: number, dir: number, start: number, max: number): Promise<AfpEntry[]> {
    const head = new Uint8Array(18);
    const v = new DataView(head.buffer);
    head[0] = AFP_CMD.enumerate;
    head[1] = 0;
    v.setUint16(2, volume, false);
    v.setUint32(4, dir, false);
    v.setUint16(8, FILE_BITMAP, false);
    v.setUint16(10, DIR_BITMAP, false);
    v.setUint16(12, max, false);
    v.setUint16(14, start, false);
    v.setUint16(16, 16384, false);
    let reply: Uint8Array;
    try {
      reply = await this.#afpCommand(OP.clientEnumerate, concatBytes(head, writePathName("")));
    } catch (error) {
      if (error instanceof AfpError && error.status === AFP_ERR.objectNotFound) return [];
      throw error;
    }
    if (reply.length < 6) return [];
    const rv = new DataView(reply.buffer, reply.byteOffset, reply.byteLength);
    const fileBm = rv.getUint16(0, false);
    const dirBm = rv.getUint16(2, false);
    const count = rv.getUint16(4, false);
    let at = 6;
    const out: AfpEntry[] = [];
    for (let i = 0; i < count && at + 2 <= reply.length; i++) {
      const structLen = reply[at] ?? 0;
      const isDir = ((reply[at + 1] ?? 0) & 0x80) !== 0;
      if (structLen < 2 || at + structLen > reply.length) break;
      out.push(parseEntryParams(reply, at + 2, isDir, isDir ? dirBm : fileBm));
      at += structLen;
    }
    return out;
  }

  async getInfo(volume: number, dir: number, name: string): Promise<AfpEntry> {
    const head = new Uint8Array(12);
    const v = new DataView(head.buffer);
    head[0] = AFP_CMD.getFileDirParms;
    head[1] = 0;
    v.setUint16(2, volume, false);
    v.setUint32(4, dir, false);
    v.setUint16(8, FILE_BITMAP, false);
    v.setUint16(10, DIR_BITMAP, false);
    const reply = await this.#afpCommand(OP.clientGetInfo, concatBytes(head, writePathName(name)));
    const rv = new DataView(reply.buffer, reply.byteOffset, reply.byteLength);
    const fileBm = rv.getUint16(0, false);
    const dirBm = rv.getUint16(2, false);
    const isDir = ((reply[4] ?? 0) & 0x80) !== 0;
    return parseEntryParams(reply, 6, isDir, isDir ? dirBm : fileBm);
  }

  async forkOpen(
    volume: number,
    dir: number,
    name: string,
    rsrc: boolean,
    access: number,
  ): Promise<{ fork: number; length: number }> {
    const head = new Uint8Array(12);
    const v = new DataView(head.buffer);
    head[0] = AFP_CMD.openFork;
    head[1] = rsrc ? 0x80 : 0x00;
    v.setUint16(2, volume, false);
    v.setUint32(4, dir, false);
    v.setUint16(8, rsrc ? 1 << 10 : 1 << 9, false); // ForkLen bitmap
    v.setUint16(10, access, false);
    const reply = await this.#afpCommand(OP.clientForkOpen, concatBytes(head, writePathName(name)));
    const rv = new DataView(reply.buffer, reply.byteOffset, reply.byteLength);
    const fork = rv.getUint16(2, false);
    const length = reply.length >= 8 ? rv.getUint32(4, false) : 0;
    return { fork, length };
  }

  async forkRead(fork: number, offset: number, length: number): Promise<Uint8Array> {
    const body = new Uint8Array(14);
    const v = new DataView(body.buffer);
    body[0] = AFP_CMD.read;
    v.setUint16(2, fork, false);
    v.setUint32(4, offset, false);
    v.setUint32(8, length, false);
    try {
      return await this.#afpCommand(OP.clientForkRead, body);
    } catch (error) {
      if (error instanceof AfpError && error.status === AFP_ERR.eofErr) return new Uint8Array(0);
      throw error;
    }
  }

  async forkWrite(fork: number, offset: number, bytes: Uint8Array): Promise<number> {
    const head = new Uint8Array(12);
    const v = new DataView(head.buffer);
    head[0] = AFP_CMD.write;
    v.setUint16(2, fork, false);
    v.setUint32(4, offset, false);
    v.setUint32(8, bytes.length, false);
    const reply = await this.#afpWrite(OP.clientForkWrite, head, bytes);
    if (reply.length >= 4) {
      const lastOff = new DataView(reply.buffer, reply.byteOffset, reply.byteLength).getUint32(
        0,
        false,
      );
      return Math.max(0, lastOff - offset);
    }
    return bytes.length;
  }

  async forkSetLength(fork: number, length: number): Promise<void> {
    const body = new Uint8Array(10);
    const v = new DataView(body.buffer);
    body[0] = AFP_CMD.setForkParms;
    v.setUint16(2, fork, false);
    v.setUint16(4, 1 << 9, false); // DataForkLen
    v.setUint32(6, length, false);
    await this.#afpCommand(OP.clientForkSetLength, body);
  }

  async forkFlush(fork: number): Promise<void> {
    const body = new Uint8Array(4);
    body[0] = AFP_CMD.flushFork;
    new DataView(body.buffer).setUint16(2, fork, false);
    await this.#afpCommand(OP.clientForkFlush, body);
  }

  async forkClose(fork: number): Promise<void> {
    const body = new Uint8Array(4);
    body[0] = AFP_CMD.closeFork;
    new DataView(body.buffer).setUint16(2, fork, false);
    await this.#afpCommand(OP.clientCloseFork, body);
  }

  async createFile(volume: number, dir: number, name: string): Promise<void> {
    const head = new Uint8Array(8);
    const v = new DataView(head.buffer);
    head[0] = AFP_CMD.createFile;
    v.setUint16(2, volume, false);
    v.setUint32(4, dir, false);
    await this.#afpCommand(OP.clientCreateFile, concatBytes(head, writePathName(name)));
  }

  async createDir(volume: number, dir: number, name: string): Promise<number> {
    const head = new Uint8Array(8);
    const v = new DataView(head.buffer);
    head[0] = AFP_CMD.createDir;
    v.setUint16(2, volume, false);
    v.setUint32(4, dir, false);
    const reply = await this.#afpCommand(
      OP.clientCreateDir,
      concatBytes(head, writePathName(name)),
    );
    return reply.length >= 4
      ? new DataView(reply.buffer, reply.byteOffset, reply.byteLength).getUint32(0, false)
      : 0;
  }

  async deleteItem(volume: number, dir: number, name: string): Promise<void> {
    const head = new Uint8Array(8);
    const v = new DataView(head.buffer);
    head[0] = AFP_CMD.delete;
    v.setUint16(2, volume, false);
    v.setUint32(4, dir, false);
    await this.#afpCommand(OP.clientDeleteItem, concatBytes(head, writePathName(name)));
  }

  async renameItem(volume: number, dir: number, name: string, to: string): Promise<void> {
    const head = new Uint8Array(8);
    const v = new DataView(head.buffer);
    head[0] = AFP_CMD.rename;
    v.setUint16(2, volume, false);
    v.setUint32(4, dir, false);
    await this.#afpCommand(
      OP.clientRenameItem,
      concatBytes(head, writePathName(name), writePathName(to)),
    );
  }

  async move(
    volume: number,
    fromDir: number,
    name: string,
    toDir: number,
    newName: string,
  ): Promise<void> {
    const head = new Uint8Array(12);
    const v = new DataView(head.buffer);
    head[0] = AFP_CMD.moveAndRename;
    v.setUint16(2, volume, false);
    v.setUint32(4, fromDir, false);
    v.setUint32(8, toDir, false);
    await this.#afpCommand(
      OP.clientMove,
      concatBytes(head, writePathName(name), writePathName(""), writePathName(newName)),
    );
  }

  async disconnect(): Promise<void> {
    if (this.#transport.closed) return;
    try {
      await this.#afpCommand(OP.clientDisconnect, Uint8Array.of(AFP_CMD.logout, 0));
      await this.#transport.request(DSI_CMD.closeSession, new Uint8Array(0));
    } catch {
      /* best-effort logout */
    } finally {
      this.#transport.close();
    }
  }
}
