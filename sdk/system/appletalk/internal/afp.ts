// The AFP client ops of the station (Embed/README.md, "Client ops in
// detail"), typed, on the page side. Everything here is a thin wrapper over
// one `request(op, payload)` — the station worker's — so it is tested
// headless against the real module (afp-source.test.ts) and over doubles
// that answer with crafted records.
//
// Rules:
// - ONE wrapper (`call`) sends every op. It traces the op, the session
//   handle, the payload and reply sizes, the status and the time — never a
//   payload's bytes, so a password cannot reach a log through it.
// - A payload is built fresh for each call: the station transfers the
//   buffer to its worker, so a reused one would be detached.
// - Requests on one session go through a small queue: at most
//   SESSION_INFLIGHT at a time (the engine runs one handle's requests in
//   order anyway), at most SESSION_QUEUE waiting. A slow Mac fills only its
//   own queue; another session's requests and the server role never wait
//   behind it.
// - Everything a server says is untrusted: counts, lengths and names come
//   through RecordReader (which throws past the end), and callers bound what
//   they accumulate.

import { YoreError } from "../../../std/errors.ts";
import { dbg } from "./debug.ts";
import { OP, opName, RecordReader, RecordWriter, STATUS } from "./records.ts";

/** What the AFP client needs of a station: one request, answered. */
export interface StationRequests {
  request(op: number, payload?: Uint8Array): Promise<{ status: number; payload: Uint8Array }>;
}

/** AFP result codes a client sees (AFP 2.1, Inside AppleTalk ch. 13). */
export const AFP_ERR = {
  accessDenied: -5000,
  badUAM: -5002,
  bitmapErr: -5004,
  dirNotEmpty: -5007,
  diskFull: -5008,
  eofErr: -5009,
  fileBusy: -5010,
  miscErr: -5014,
  objectExists: -5017,
  objectNotFound: -5018,
  paramErr: -5019,
  objectLocked: -5013,
  serverGoingDown: -5027,
  userNotAuth: -5023,
  volLocked: -5031,
  objectTypeErr: -5025,
  callNotSupported: -5024,
  /** ASP: the server has as many sessions as it allows. */
  aspServerBusy: -1071,
} as const;

/** A failed op: its status, and the engine's message for -4. */
export class AfpError extends Error {
  readonly status: number;
  constructor(op: number, status: number, message: string) {
    super(`${opName(op)} failed (${String(status)})${message ? `: ${message}` : ""}`);
    this.status = status;
  }
}

/** One NBP entity a lookup found. */
export interface NbpEntity {
  readonly object: string;
  readonly type: string;
  readonly zone: string;
  readonly net: number;
  readonly node: number;
  readonly socket: number;
}

/** What FPGetSrvrInfo says (no session). */
export interface ServerInfo {
  readonly name: string;
  readonly machine: string;
  readonly versions: readonly string[];
  readonly uams: readonly string[];
}

/** A login method, as the module numbers them. */
export const UAM = { guest: 0, cleartext: 1, randnum: 2, twoWay: 3 } as const;
export type UamCode = (typeof UAM)[keyof typeof UAM];

/** The module's UAM for a name a server advertised (servers vary the case:
 *  System 7.5 says "Cleartxt passwrd" and "Randnum exchange"). */
export function uamCode(name: string): UamCode | null {
  switch (name.trim().toLowerCase()) {
    case "no user authent":
      return UAM.guest;
    case "cleartxt passwrd":
      return UAM.cleartext;
    case "randnum exchange":
      return UAM.randnum;
    case "2-way randnum exchange":
      return UAM.twoWay;
    default:
      return null;
  }
}

/** The strongest password login a server offers that the module speaks:
 *  2-Way Randnum, then Randnum, then clear text; null when none. */
export function bestPasswordUam(uams: readonly string[]): UamCode | null {
  const codes = new Set(uams.map(uamCode));
  for (const code of [UAM.twoWay, UAM.randnum, UAM.cleartext] as const)
    if (codes.has(code)) return code;
  return null;
}

/** A volume the server lists (FPGetSrvrParms). */
export interface ServerVolume {
  readonly name: string;
  readonly hasPassword: boolean;
}

/** An opened volume (FPOpenVol + FPGetSrvrParms' server time). */
export interface OpenedVolume {
  readonly id: number;
  readonly readOnly: boolean;
  readonly hasPassword: boolean;
  readonly bytesFree: number;
  readonly bytesTotal: number;
  /** The server's clock, AFP seconds (since 2000-01-01, its own zone). */
  readonly serverTime: number;
}

/** A file or directory (FPGetFileDirParms / FPEnumerate entry). */
export interface AfpEntry {
  readonly nodeId: number;
  readonly parentId: number;
  readonly dir: boolean;
  readonly attributes: number;
  /** Raw AFP dates in the server's clock; NEVER means none. */
  readonly created: number;
  readonly modified: number;
  readonly backup: number;
  readonly finderInfo: Uint8Array;
  readonly dataLength: number;
  readonly rsrcLength: number;
  readonly offspring: number;
  readonly accessRights: number;
  readonly name: string;
}

/** The AFP date that means "never" (i32 min). */
export const NEVER = -0x80000000;

/** File attribute bits (FPGetFileDirParms). */
export const ATTR = {
  invisible: 0x0001,
  system: 0x0004,
  writeInhibit: 0x0020,
  renameInhibit: 0x0080,
  deleteInhibit: 0x0100,
} as const;

/** The user-access byte of an AFP access-rights field (the high byte, the
 *  field read big-endian): what THIS session may do in a directory. */
export const USER_ACCESS = {
  /** See folders. */
  search: 0x01,
  /** See files. */
  read: 0x02,
  /** Make changes. */
  write: 0x04,
  owner: 0x80,
} as const;

/** The session's own access to a directory, from its access rights. */
export function userAccess(accessRights: number): number {
  return (accessRights >>> 24) & 0xff;
}

/** Reads one entry (Embed/README.md "Entry"). */
export function readEntry(r: RecordReader): AfpEntry {
  const nodeId = r.u32();
  const parentId = r.u32();
  const dir = (r.u8() & 1) === 1;
  const attributes = r.u16();
  const created = r.i32();
  const modified = r.i32();
  const backup = r.i32();
  const finderInfo = r.bytes(32).slice();
  const dataLength = r.u32();
  const rsrcLength = r.u32();
  const offspring = r.u16();
  r.u32(); // owner
  r.u32(); // group
  const accessRights = r.u32();
  const name = r.str();
  return {
    nodeId,
    parentId,
    dir,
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

/** Type, creator and Finder flags from 32 bytes of Finder info (a file's). */
export function finderFields(info: Uint8Array): {
  macType: string;
  macCreator: string;
  finderFlags: number;
} {
  const code = (at: number) => String.fromCharCode(...info.subarray(at, at + 4));
  return {
    macType: code(0),
    macCreator: code(4),
    finderFlags: ((info[8] ?? 0) << 8) | (info[9] ?? 0),
  };
}

/** Finder info with type, creator and flags set (the rest kept). */
export function withFinderFields(
  info: Uint8Array,
  fields: { macType?: string; macCreator?: string; finderFlags?: number },
): Uint8Array {
  const out = new Uint8Array(32);
  out.set(info.subarray(0, 32));
  const put = (at: number, code: string | undefined) => {
    if (code === undefined || code.length !== 4) return;
    for (let i = 0; i < 4; i++) out[at + i] = code.charCodeAt(i) & 0xff;
  };
  put(0, fields.macType);
  put(4, fields.macCreator);
  if (fields.finderFlags !== undefined) {
    out[8] = (fields.finderFlags >> 8) & 0xff;
    out[9] = fields.finderFlags & 0xff;
  }
  return out;
}

/** AFP access modes for opening a fork. */
export const ACCESS = { read: 0x0001, readWrite: 0x0003 } as const;

/** Most bytes one clientForkRead/Write carries (the module's cap). */
export const MAX_TRANSFER = 1024 * 1024;
/** Requests one session runs at once, and how many may wait. */
export const SESSION_INFLIGHT = 4;
export const SESSION_QUEUE = 64;

/** The u32 that names a session in every client op. */
type Handle = number;

const textOf = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

/** One op, traced. Never logs a payload's bytes. */
async function call(
  station: StationRequests,
  op: number,
  payload: Uint8Array,
  handle: Handle | null,
): Promise<RecordReader> {
  const started = performance.now();
  const size = payload.length;
  let response: { status: number; payload: Uint8Array };
  try {
    response = await station.request(op, payload);
  } catch (error) {
    dbg("afp", opName(op), handle ?? "-", `${String(size)} B`, "station error", String(error));
    throw new YoreError("The AppleTalk station stopped.", "EOFFLINE");
  }
  const ms = Math.round(performance.now() - started);
  dbg(
    "afp",
    opName(op),
    handle ?? "-",
    `${String(size)} B`,
    response.status,
    `${String(response.payload.length)} B`,
    `${String(ms)} ms`,
  );
  if (response.status !== 0)
    throw new AfpError(
      op,
      response.status,
      response.status === STATUS.failed || response.status === STATUS.timedOut
        ? textOf(response.payload)
        : "",
    );
  return new RecordReader(response.payload);
}

/** NBP lookup of `=:<type>@*` for up to `timeoutMs`. */
export async function discover(
  station: StationRequests,
  type: string,
  timeoutMs: number,
): Promise<NbpEntity[]> {
  const r = await call(
    station,
    OP.discover,
    new RecordWriter().u32(timeoutMs).str(type).done(),
    null,
  );
  const count = r.u16();
  const out: NbpEntity[] = [];
  for (let i = 0; i < count; i++)
    out.push({
      object: r.str(),
      type: r.str(),
      zone: r.str(),
      net: r.u16(),
      node: r.u8(),
      socket: r.u8(),
    });
  return out;
}

function readInfo(r: RecordReader): ServerInfo {
  const name = r.str();
  const machine = r.str();
  const versions = Array.from({ length: r.u8() }, () => r.str());
  const uams = Array.from({ length: r.u8() }, () => r.str());
  return { name, machine, versions, uams };
}

/** FPGetSrvrInfo: no session, cheap. */
export async function serverInfo(
  station: StationRequests,
  at: { net: number; node: number; socket: number },
): Promise<ServerInfo> {
  const r = await call(
    station,
    OP.clientServerInfo,
    new RecordWriter().u16(at.net).u8(at.node).u8(at.socket).done(),
    null,
  );
  return readInfo(r);
}

/** An AFP session with one server, by its handle. */
export class AfpSession {
  readonly handle: Handle;
  readonly info: ServerInfo;
  readonly #station: StationRequests;
  #running = 0;
  readonly #waiting: (() => void)[] = [];
  #closed = false;

  private constructor(station: StationRequests, handle: Handle, info: ServerInfo) {
    this.#station = station;
    this.handle = handle;
    this.info = info;
  }

  /** ASP OpenSess (and the module's address verification). */
  static async connect(
    station: StationRequests,
    at: { net: number; node: number; socket: number },
  ): Promise<AfpSession> {
    const r = await call(
      station,
      OP.clientConnect,
      new RecordWriter().u16(at.net).u8(at.node).u8(at.socket).done(),
      null,
    );
    const handle = r.u32();
    return new AfpSession(station, handle, readInfo(r));
  }

  /** Requests waiting or running on this session (the debug dump). */
  get depth(): { running: number; waiting: number } {
    return { running: this.#running, waiting: this.#waiting.length };
  }

  get closed(): boolean {
    return this.#closed;
  }

  async #op(op: number, build: (w: RecordWriter) => RecordWriter): Promise<RecordReader> {
    if (this.#closed) throw new YoreError("The session is closed.", "EOFFLINE");
    if (this.#running >= SESSION_INFLIGHT) {
      if (this.#waiting.length >= SESSION_QUEUE)
        throw new YoreError("Too many requests are waiting for this Mac.", "EBUSY");
      await new Promise<void>((resume) => {
        this.#waiting.push(resume);
      });
      if (this.closed) throw new YoreError("The session is closed.", "EOFFLINE");
    }
    this.#running++;
    try {
      return await call(
        this.#station,
        op,
        build(new RecordWriter().u32(this.handle)).done(),
        this.handle,
      );
    } finally {
      this.#running--;
      this.#waiting.shift()?.();
    }
  }

  /** FPLogin. `password` is the exact bytes (≤ 8; the module pads them). */
  async login(uam: UamCode, user: string, password: Uint8Array): Promise<void> {
    if (password.length > 8) throw new AfpError(OP.clientLogin, AFP_ERR.paramErr, "");
    await this.#op(OP.clientLogin, (w) => w.u8(uam).str(user).u8(password.length).bytes(password));
  }

  async volumes(): Promise<ServerVolume[]> {
    const r = await this.#op(OP.clientVolumes, (w) => w);
    return Array.from({ length: r.u16() }, () => {
      const flags = r.u8();
      return { hasPassword: (flags & 1) === 1, name: r.str() };
    });
  }

  async openVolume(name: string, password: Uint8Array | null): Promise<OpenedVolume> {
    const pw = password ?? new Uint8Array(0);
    if (pw.length > 8) throw new AfpError(OP.clientOpenVolumeRef, AFP_ERR.paramErr, "");
    const r = await this.#op(OP.clientOpenVolumeRef, (w) => w.str(name).u8(pw.length).bytes(pw));
    const id = r.u16();
    const attributes = r.u16();
    r.u16(); // signature
    r.i32(); // created
    r.i32(); // modified
    r.i32(); // backup
    const bytesFree = r.u32();
    const bytesTotal = r.u32();
    const serverTime = r.i32();
    return {
      id,
      readOnly: (attributes & 1) === 1,
      hasPassword: (attributes & 2) === 2,
      bytesFree,
      bytesTotal,
      serverTime,
    };
  }

  async closeVolume(volume: number): Promise<void> {
    await this.#op(OP.clientCloseVolume, (w) => w.u16(volume));
  }

  /** One page of a directory: at most `max` entries from `start` (1-based).
   *  Past the last entry: an empty page (the module's ObjectNotFound). */
  async enumerate(volume: number, dir: number, start: number, max: number): Promise<AfpEntry[]> {
    let r: RecordReader;
    try {
      r = await this.#op(OP.clientEnumerate, (w) =>
        w.u16(volume).u32(dir).str("").u16(start).u16(max).u16(0),
      );
    } catch (error) {
      if (error instanceof AfpError && error.status === AFP_ERR.objectNotFound) return [];
      throw error;
    }
    const count = r.u16();
    return Array.from({ length: count }, () => readEntry(r));
  }

  async getInfo(volume: number, dir: number, name: string): Promise<AfpEntry> {
    const r = await this.#op(OP.clientGetInfo, (w) => w.u16(volume).u32(dir).str(name));
    return readEntry(r);
  }

  async forkOpen(
    volume: number,
    dir: number,
    name: string,
    rsrc: boolean,
    access: number,
  ): Promise<{ fork: number; length: number }> {
    const r = await this.#op(OP.clientForkOpen, (w) =>
      w
        .u16(volume)
        .u32(dir)
        .str(name)
        .u8(rsrc ? 1 : 0)
        .u16(access),
    );
    return { fork: r.u16(), length: r.u32() };
  }

  async forkRead(fork: number, offset: number, length: number): Promise<Uint8Array> {
    const r = await this.#op(OP.clientForkRead, (w) => w.u16(fork).u32(offset).u32(length));
    return r.rest().slice();
  }

  async forkWrite(fork: number, offset: number, bytes: Uint8Array): Promise<number> {
    const r = await this.#op(OP.clientForkWrite, (w) => w.u16(fork).u32(offset).bytes(bytes));
    return r.u32();
  }

  async forkSetLength(fork: number, length: number): Promise<void> {
    await this.#op(OP.clientForkSetLength, (w) => w.u16(fork).u32(length));
  }

  async forkFlush(fork: number): Promise<void> {
    await this.#op(OP.clientForkFlush, (w) => w.u16(fork));
  }

  async forkClose(fork: number): Promise<void> {
    await this.#op(OP.clientCloseFork, (w) => w.u16(fork));
  }

  async createFile(volume: number, dir: number, name: string): Promise<void> {
    await this.#op(OP.clientCreateFile, (w) => w.u16(volume).u32(dir).str(name));
  }

  async createDir(volume: number, dir: number, name: string): Promise<number> {
    const r = await this.#op(OP.clientCreateDir, (w) => w.u16(volume).u32(dir).str(name));
    return r.u32();
  }

  async deleteItem(volume: number, dir: number, name: string): Promise<void> {
    await this.#op(OP.clientDeleteItem, (w) => w.u16(volume).u32(dir).str(name));
  }

  async renameItem(volume: number, dir: number, name: string, to: string): Promise<void> {
    await this.#op(OP.clientRenameItem, (w) => w.u16(volume).u32(dir).str(name).str(to));
  }

  async move(
    volume: number,
    fromDir: number,
    name: string,
    toDir: number,
    newName: string,
  ): Promise<void> {
    await this.#op(OP.clientMove, (w) =>
      w.u16(volume).u32(fromDir).str(name).u32(toDir).str(newName),
    );
  }

  /** FPSetFileDirParms: Finder info and/or dates (bitmap bits 5, 2, 3). */
  async setInfo(
    volume: number,
    dir: number,
    name: string,
    set: { finderInfo?: Uint8Array; created?: number; modified?: number },
  ): Promise<void> {
    let bitmap = 0;
    if (set.created !== undefined) bitmap |= 1 << 2;
    if (set.modified !== undefined) bitmap |= 1 << 3;
    if (set.finderInfo) bitmap |= 1 << 5;
    if (!bitmap) return;
    const info = new Uint8Array(32);
    if (set.finderInfo) info.set(set.finderInfo.subarray(0, 32));
    await this.#op(OP.clientSetInfo, (w) =>
      w
        .u16(volume)
        .u32(dir)
        .str(name)
        .u16(bitmap)
        .u16(0)
        .u32(set.created ?? 0)
        .u32(set.modified ?? 0)
        .u32(0)
        .bytes(info),
    );
  }

  async serverMessage(): Promise<string> {
    const r = await this.#op(OP.clientGetServerMessage, (w) => w);
    return r.str();
  }

  /** FPLogout + CloseSess; releases the handle. Never throws. */
  async disconnect(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    for (const resume of this.#waiting.splice(0)) resume();
    try {
      await call(
        this.#station,
        OP.clientDisconnect,
        new RecordWriter().u32(this.handle).done(),
        this.handle,
      );
    } catch (error) {
      dbg("afp", "disconnect", this.handle, String(error));
    }
  }

  /** The session is gone (lost, or the station stopped): fail what waits. */
  markLost(): void {
    this.#closed = true;
    for (const resume of this.#waiting.splice(0)) resume();
  }
}
