import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
// The AfterTalk embedder ABI's wire format (vendor/aftertalk, the source
// repo's Embed/README.md is the reference). Every request, response, event,
// volume call and volume reply is one record:
//
//     offset size field
//          0    4 length   whole record, header included
//          4    4 id       request id / volume call id (0 in a request)
//          8    2 op
//         10    2 flags    0
//         12    4 status   0 ok; < 0 failure
//         16    … payload
//
// Little-endian integers; `str` is a u16 byte count and UTF-8; file data is
// raw bytes. Pure: no browser, worker or VFS dependency, so it loads under
// `bun test` and in the station worker alike.

/** Operation codes (requests, events and volume calls). */
export const OP = {
  discover: 0x01,
  serverStart: 0x10,
  /** Optional payload: u32 grace seconds, str message (an AFP shutdown
   *  attention first). Completes once every volume call is answered. */
  serverStop: 0x11,
  serverSessions: 0x12,
  serverMessage: 0x13,
  // Client ops: clientConnect answers a u32 session handle (never 0); every
  // other client op's payload starts with one (Embed/README.md).
  clientConnect: 0x20,
  clientLoginGuest: 0x21,
  clientVolumes: 0x22,
  clientOpenVolume: 0x23,
  clientList: 0x24,
  clientRead: 0x25,
  clientWrite: 0x26,
  clientRename: 0x27,
  clientDelete: 0x28,
  clientDisconnect: 0x29,
  clientOpenFork: 0x2a,
  clientWriteFork: 0x2b,
  clientCloseFork: 0x2c,
  clientSessions: 0x2d,
  clientServerInfo: 0x2e,
  clientLogin: 0x2f,
  clientOpenVolumeRef: 0x30,
  clientEnumerate: 0x31,
  clientGetInfo: 0x32,
  clientForkOpen: 0x33,
  clientForkRead: 0x34,
  clientForkWrite: 0x35,
  clientForkSetLength: 0x36,
  clientForkFlush: 0x37,
  clientCreateFile: 0x38,
  clientCreateDir: 0x39,
  clientDeleteItem: 0x3a,
  clientRenameItem: 0x3b,
  clientMove: 0x3c,
  clientSetInfo: 0x3d,
  clientGetServerMessage: 0x3e,
  clientCloseVolume: 0x3f,
  volumeInfo: 0x40,
  volumeEnumerate: 0x41,
  volumeGetInfo: 0x42,
  volumeCreateFile: 0x43,
  volumeCreateDirectory: 0x44,
  volumeDelete: 0x45,
  volumeRename: 0x46,
  forkOpen: 0x47,
  forkRead: 0x48,
  forkWrite: 0x49,
  forkGetLength: 0x4a,
  forkSetLength: 0x4b,
  forkClose: 0x4c,
  volumeSetInfo: 0x4d,
  // Optional volume calls, sent only for volumes whose serverStart flags ask
  // (VOLUME_FLAG): Yore asks for neither, so the module answers FPMoveAndRename
  // with CallNotSupported and keeps each volume's Desktop database itself.
  volumeMove: 0x4e,
  dtGetIcon: 0x50,
  dtGetIconInfo: 0x51,
  dtAddIcon: 0x52,
  dtAddAppl: 0x53,
  dtRemoveAppl: 0x54,
  dtGetAppl: 0x55,
  dtGetComment: 0x56,
  dtSetComment: 0x57,
  /** Events (host_event): switch on the op. */
  responseReady: 0x80,
  sessionLost: 0x81,
  serverSessionOpened: 0x82,
  serverSessionClosed: 0x83,
  /** Client sessions only (an ASP Attention from a server Yore is a client of). */
  clientAttention: 0x84,
} as const;

/** serverStart's per-volume flags. */
export const VOLUME_FLAG = {
  readOnly: 0x01,
  /** The host keeps the Desktop database (the dt calls are sent). */
  hostsDesktop: 0x02,
  /** The host can move items (volumeMove is sent). */
  canMove: 0x04,
} as const;

/** The name of an op code, for logs ("forkRead"), or its hex. */
export function opName(op: number): string {
  for (const [name, code] of Object.entries(OP)) if (code === op) return name;
  return `0x${op.toString(16)}`;
}

/** AFP result codes a volume reply may carry as its status. */
export const AFP = {
  accessDenied: -5000,
  cantMove: -5005,
  dirNotEmpty: -5007,
  diskFull: -5008,
  itemNotFound: -5012,
  miscErr: -5014,
  tooManyFilesOpen: -5015,
  objectExists: -5017,
  objectNotFound: -5018,
  paramErr: -5019,
  objectTypeErr: -5025,
  iconTypeError: -5030,
  volLocked: -5031,
  /** A call the host does not implement. */
  callNotSupported: -5024,
  /** New logins while a stopping server's grace period runs. */
  serverGoingDown: -5027,
} as const;

/** The module's own failure statuses. */
export const STATUS = {
  malformed: -1,
  unknownOp: -2,
  badState: -3,
  failed: -4,
  timedOut: -5,
  /** A client op named an unknown or released session handle. */
  noSession: -6,
  /** The client session was lost (CloseSess from its server, or silence). */
  sessionLost: -7,
} as const;

const HEADER = 16;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Builds a payload field by field. */
export class RecordWriter {
  #parts: Uint8Array[] = [];
  #length = 0;

  #push(bytes: Uint8Array): this {
    this.#parts.push(bytes);
    this.#length += bytes.length;
    return this;
  }
  u8(value: number): this {
    return this.#push(Uint8Array.of(value & 0xff));
  }
  u16(value: number): this {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, value & 0xffff, true);
    return this.#push(b);
  }
  u32(value: number): this {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, value >>> 0, true);
    return this.#push(b);
  }
  u64(value: number): this {
    const b = new Uint8Array(8);
    new DataView(b.buffer).setBigUint64(0, BigInt(Math.max(0, Math.floor(value))), true);
    return this.#push(b);
  }
  str(value: string): this {
    const bytes = encoder.encode(value);
    if (bytes.length > 0xffff) throw new RangeError("record string longer than 65535 bytes");
    return this.u16(bytes.length).#push(bytes);
  }
  bytes(value: Uint8Array): this {
    return this.#push(value);
  }
  get length(): number {
    return this.#length;
  }
  done(): Uint8Array {
    const out = new Uint8Array(this.#length);
    let at = 0;
    for (const part of this.#parts) {
      out.set(part, at);
      at += part.length;
    }
    return out;
  }
}

/** Reads a payload field by field; throws a RangeError past its end. */
export class RecordReader {
  readonly #bytes: Uint8Array;
  readonly #view: DataView;
  #at = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  #need(n: number): number {
    const at = this.#at;
    if (at + n > this.#bytes.length) throw new RangeError("record payload too short");
    this.#at += n;
    return at;
  }
  u8(): number {
    return checkedInvariant(this.#bytes[this.#need(1)], "required this.#bytes[this.#need(1)]");
  }
  u16(): number {
    return this.#view.getUint16(this.#need(2), true);
  }
  u32(): number {
    return this.#view.getUint32(this.#need(4), true);
  }
  i32(): number {
    return this.#view.getInt32(this.#need(4), true);
  }
  u64(): number {
    const value = this.#view.getBigUint64(this.#need(8), true);
    if (value > BigInt(Number.MAX_SAFE_INTEGER))
      throw new RangeError(`64-bit field ${String(value)} is out of range`);
    return Number(value);
  }
  str(): string {
    const n = this.u16();
    const at = this.#need(n);
    return decoder.decode(this.#bytes.subarray(at, at + n));
  }
  bytes(n: number): Uint8Array {
    const at = this.#need(n);
    return this.#bytes.subarray(at, at + n);
  }
  /** Everything not yet read. */
  rest(): Uint8Array {
    const at = this.#at;
    this.#at = this.#bytes.length;
    return this.#bytes.subarray(at);
  }
  get remaining(): number {
    return this.#bytes.length - this.#at;
  }
}

/** One record, decoded. `payload` is a view into the bytes it came from. */
export interface AtRecord {
  readonly id: number;
  readonly op: number;
  readonly status: number;
  readonly payload: Uint8Array;
}

/** Encodes one record. */
export function encodeRecord(record: {
  id?: number;
  op: number;
  status?: number;
  payload?: Uint8Array;
}): Uint8Array {
  const payload = record.payload ?? new Uint8Array(0);
  const out = new Uint8Array(HEADER + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length, true);
  view.setUint32(4, (record.id ?? 0) >>> 0, true);
  view.setUint16(8, record.op, true);
  view.setUint16(10, 0, true);
  view.setInt32(12, record.status ?? 0, true);
  out.set(payload, HEADER);
  return out;
}

/** Decodes one record; throws when the header is short or its length lies. */
export function decodeRecord(bytes: Uint8Array): AtRecord {
  if (bytes.length < HEADER) throw new RangeError(`record of ${String(bytes.length)} bytes`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = view.getUint32(0, true);
  if (length !== bytes.length)
    throw new RangeError(`record length ${String(length)} ≠ ${String(bytes.length)}`);
  return {
    id: view.getUint32(4, true),
    op: view.getUint16(8, true),
    status: view.getInt32(12, true),
    payload: bytes.subarray(HEADER),
  };
}

/** One AFP server session, as serverSessions and the serverSessionOpened
 *  event describe it. */
export interface ServerSession {
  /** Never reused while the server runs. */
  readonly id: number;
  /** The workstation's AppleTalk address. */
  readonly net: number;
  readonly node: number;
  readonly socket: number;
  readonly loggedIn: boolean;
  readonly guest: boolean;
  /** "" before login (and for a guest). */
  readonly user: string;
  readonly openForks: number;
  /** The volumes it has open, by Mac name. */
  readonly volumes: readonly string[];
  /** Unix ms. */
  readonly since: number;
}

/** Reads one session entry (Embed/README.md, "Session entry"). */
export function readServerSession(r: RecordReader): ServerSession {
  const id = r.u32();
  const net = r.u16();
  const node = r.u8();
  const socket = r.u8();
  const flags = r.u8();
  const user = r.str();
  const openForks = r.u16();
  const volumes = Array.from({ length: r.u8() }, () => r.str());
  const since = r.u64();
  return {
    id,
    net,
    node,
    socket,
    loggedIn: (flags & 1) !== 0,
    guest: (flags & 2) !== 0,
    user,
    openForks,
    volumes,
    since,
  };
}

/** Why a server session ended (serverSessionClosed). */
export const SESSION_CLOSED = {
  /** The Mac sent CloseSess (normally after FPLogout). */
  clientClosed: 1,
  /** Nothing heard from it for the session timeout. */
  timedOut: 2,
  /** The server stopped. */
  serverStopped: 3,
} as const;
