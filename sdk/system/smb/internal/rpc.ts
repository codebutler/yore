// Named-pipe RPC codecs for SMB share & server enumeration (both server and client):
// 1. DCE/RPC ([MS-RPCE]) over \PIPE\srvsvc ([MS-SRVS]):
//    - Bind / BindAck (UUID 4B324FC8-1670-01D3-1278-5A47BF6EE188 v3.0, NDR 2.0)
//    - NetrShareEnum (Opnum 15, SHARE_INFO_1 / SHARE_INFO_0)
//    - NetrShareGetInfo (Opnum 16, SHARE_INFO_1)
//    - NetrServerGetInfo (Opnum 21, SERVER_INFO_101)
// 2. RAP ([MS-RAP]) over \PIPE\LANMAN (required by Windows 95/98/ME):
//    - NetShareEnum (Opcode 0x0000, NetShareInfo0 / NetShareInfo1)
//    - NetServerEnum2 (Opcode 0x0068, NetServerInfo0 / NetServerInfo1)

import { concatBytes, decodeOem, decodeUtf16Le, encodeOem, encodeUtf16Le, u8 } from "./types.ts";

/**
 * [MS-SRVS] Section 2.2.2.4 Share Types:
 * STYPE_DISKTREE (0x00000000), STYPE_PRINTQ (0x00000001),
 * STYPE_DEVICE (0x00000002), STYPE_IPC (0x00000003),
 * STYPE_SPECIAL (0x80000000).
 */
export const STYPE = {
  DISKTREE: 0x00000000,
  PRINTQ: 0x00000001,
  DEVICE: 0x00000002,
  IPC: 0x00000003,
  SPECIAL: 0x80000000,
  IPC_SPECIAL: 0x80000003,
} as const;

export interface RpcShareInfo {
  readonly name: string;
  readonly type: number;
  readonly remark: string;
}

export interface RpcServerInfo {
  readonly name: string;
  readonly majorVersion: number;
  readonly minorVersion: number;
  readonly serverType: number;
  readonly comment: string;
}

// ── DCE/RPC ([MS-RPCE] / [C706] §12.6) ─────────────────────────────────────

/**
 * [MS-RPCE] / [C706] Section 12.6.3 Connection-oriented PDU types (PTYPE).
 */
export const DCERPC_PTYPE = {
  REQUEST: 0x00,
  RESPONSE: 0x02,
  FAULT: 0x03,
  BIND: 0x0b,
  BIND_ACK: 0x0c,
  BIND_NAK: 0x0d,
  ALTER_CONTEXT: 0x0e,
  ALTER_CONTEXT_RESP: 0x0f,
} as const;

/**
 * [MS-SRVS] Section 1.9 / 2.1: srvsvc interface UUID
 * 4B324FC8-1670-01D3-1278-5A47BF6EE188 (version 3.0), wire little-endian GUID.
 */
export const UUID_SRVSVC = Uint8Array.from([
  0xc8, 0x4f, 0x32, 0x4b, 0x70, 0x16, 0xd3, 0x01, 0x12, 0x78, 0x5a, 0x47, 0xbf, 0x6e, 0xe1, 0x88,
]);

/**
 * [MS-RPCE] / [C706]: 32-bit NDR transfer syntax UUID
 * 8A885D04-1CEB-11C9-9FE8-08002B104860 (version 2.0), wire little-endian GUID.
 */
export const UUID_NDR32 = Uint8Array.from([
  0x04, 0x5d, 0x88, 0x8a, 0xeb, 0x1c, 0xc9, 0x11, 0x9f, 0xe8, 0x08, 0x00, 0x2b, 0x10, 0x48, 0x60,
]);

export const SRVSVC_OPNUM = {
  NETR_SHARE_ENUM: 15,
  NETR_SHARE_GET_INFO: 16,
  NETR_SERVER_GET_INFO: 21,
} as const;

class NdrWriter {
  #chunks: Uint8Array[] = [];
  #len = 0;

  align(n: number): void {
    const pad = (n - (this.#len % n)) % n;
    if (pad > 0) this.bytes(new Uint8Array(pad));
  }

  bytes(b: Uint8Array): void {
    this.#chunks.push(b);
    this.#len += b.length;
  }

  u16(v: number): void {
    this.align(2);
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, v & 0xffff, true);
    this.bytes(b);
  }

  u32(v: number): void {
    this.align(4);
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v >>> 0, true);
    this.bytes(b);
  }

  /**
   * NDR conformant varying Unicode string ([C706] §14.3.3.2):
   * MaxCount (u32) | Offset (u32 = 0) | ActualCount (u32) | UTF-16LE chars + NUL.
   */
  conformantString(text: string): void {
    const units = text.length + 1;
    this.u32(units); // MaxCount
    this.u32(0); // Offset
    this.u32(units); // ActualCount
    this.bytes(encodeUtf16Le(text + "\0"));
  }

  done(): Uint8Array {
    return concatBytes(...this.#chunks);
  }
}

class NdrReader {
  #pos = 0;
  readonly #dv: DataView;
  readonly #buf: Uint8Array;

  constructor(buf: Uint8Array) {
    this.#buf = buf;
    this.#dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  align(n: number): void {
    const pad = (n - (this.#pos % n)) % n;
    this.#pos = Math.min(this.#buf.length, this.#pos + pad);
  }

  u32(): number {
    this.align(4);
    if (this.#pos + 4 > this.#buf.length) throw new RangeError("NDR truncated u32");
    const v = this.#dv.getUint32(this.#pos, true);
    this.#pos += 4;
    return v;
  }

  /** Read NDR conformant varying Unicode string ([C706] §14.3.3.2). */
  conformantString(): string {
    const maxCount = this.u32();
    const offset = this.u32();
    const actualCount = this.u32();
    if (actualCount > 4096 || maxCount > 4096 || offset > actualCount) {
      throw new RangeError("NDR string count out of bounds");
    }
    const byteLen = actualCount * 2;
    if (this.#pos + byteLen > this.#buf.length) throw new RangeError("NDR truncated string");
    const s = decodeUtf16Le(this.#buf.subarray(this.#pos, this.#pos + byteLen), true);
    this.#pos += byteLen;
    return s;
  }
}

function buildDceRpcHeader(opts: {
  readonly ptype: number;
  readonly flags: number;
  readonly callId: number;
  readonly fragLen: number;
}): Uint8Array {
  const hdr = new Uint8Array(16);
  const dv = new DataView(hdr.buffer);
  hdr[0] = 5; // rpc_vers = 5
  hdr[1] = 0; // rpc_vers_minor = 0
  hdr[2] = opts.ptype & 0xff;
  hdr[3] = opts.flags & 0xff; // 0x03 = PFC_FIRST_FRAG | PFC_LAST_FRAG
  // packed_drep: little-endian ASCII, IEEE float (0x10 0x00 0x00 0x00)
  hdr[4] = 0x10;
  dv.setUint16(8, opts.fragLen, true);
  dv.setUint16(10, 0, true); // auth_length
  dv.setUint32(12, opts.callId >>> 0, true);
  return hdr;
}

/** Build a client DCE/RPC Bind PDU for `\PIPE\srvsvc` (32-bit NDR). */
export function buildSrvsvcBind(callId = 1): Uint8Array {
  const body = new Uint8Array(56);
  const dv = new DataView(body.buffer);
  dv.setUint16(0, 4280, true); // max_xmit_frag
  dv.setUint16(2, 4280, true); // max_recv_frag
  dv.setUint32(4, 0, true); // assoc_group_id
  body[8] = 1; // p_context_elem count = 1
  // p_cont_elem[0]: context_id=0, n_transfer_syn=1, abstract=UUID_SRVSVC v3.0, transfer=UUID_NDR32 v2.0
  dv.setUint16(12, 0, true);
  body[14] = 1;
  body.set(UUID_SRVSVC, 16);
  dv.setUint16(32, 3, true); // major version 3
  dv.setUint16(34, 0, true); // minor version 0
  body.set(UUID_NDR32, 36);
  dv.setUint32(52, 2, true); // NDR v2.0
  const hdr = buildDceRpcHeader({
    ptype: DCERPC_PTYPE.BIND,
    flags: 0x03,
    callId,
    fragLen: 16 + body.length,
  });
  return concatBytes(hdr, body);
}

/**
 * Build a server DCE/RPC BindAck PDU ([MS-RPCE] §3.3.1.5.2 / [C706] §12.6.3.1):
 * "As specified in [C706], section 12.6.3.1, the bind_ack PDU MUST contain the
 * same number of elements in its p_result_list as the number of elements in the
 * p_context_elem array of the bind PDU."
 */
export function buildDceRpcBindAck(opts: {
  readonly callId: number;
  readonly secondaryAddr: string;
  readonly contextCount: number;
}): Uint8Array {
  const secAddrBytes = concatBytes(encodeOem(opts.secondaryAddr), Uint8Array.from([0]));
  const w = new NdrWriter();
  w.u16(4280); // max_xmit_frag
  w.u16(4280); // max_recv_frag
  w.u32(0x1001); // assoc_group_id
  w.u16(secAddrBytes.length);
  w.bytes(secAddrBytes);
  w.align(4);
  const count = Math.max(1, opts.contextCount);
  w.bytes(Uint8Array.from([count, 0, 0, 0])); // n_results + reserved
  for (let i = 0; i < count; i++) {
    // Accept the first presentation context (NDR32), reject any extra (e.g. NDR64)
    if (i === 0) {
      w.u16(0); // acceptance
      w.u16(0); // reason
      w.bytes(UUID_NDR32);
      w.u32(2);
    } else {
      w.u16(2); // provider_rejection
      w.u16(2); // proposed_transfer_syntaxes_not_supported
      w.bytes(new Uint8Array(16));
      w.u32(0);
    }
  }
  const body = w.done();
  const hdr = buildDceRpcHeader({
    ptype: DCERPC_PTYPE.BIND_ACK,
    flags: 0x03,
    callId: opts.callId,
    fragLen: 16 + body.length,
  });
  return concatBytes(hdr, body);
}

function buildDceRpcRequest(callId: number, opnum: number, stub: Uint8Array): Uint8Array {
  const reqExtra = new Uint8Array(8);
  const dv = new DataView(reqExtra.buffer);
  dv.setUint32(0, stub.length, true); // alloc_hint
  dv.setUint16(4, 0, true); // p_cont_id
  dv.setUint16(6, opnum, true);
  const hdr = buildDceRpcHeader({
    ptype: DCERPC_PTYPE.REQUEST,
    flags: 0x03,
    callId,
    fragLen: 16 + 8 + stub.length,
  });
  return concatBytes(hdr, reqExtra, stub);
}

function buildDceRpcResponse(callId: number, stub: Uint8Array): Uint8Array {
  const respExtra = new Uint8Array(8);
  const dv = new DataView(respExtra.buffer);
  dv.setUint32(0, stub.length, true); // alloc_hint
  dv.setUint16(4, 0, true); // p_cont_id
  // cancel_count=0, reserved=0
  const hdr = buildDceRpcHeader({
    ptype: DCERPC_PTYPE.RESPONSE,
    flags: 0x03,
    callId,
    fragLen: 16 + 8 + stub.length,
  });
  return concatBytes(hdr, respExtra, stub);
}

/**
 * Build a client [MS-SRVS] §3.1.4.8 NetrShareEnum (Opnum 15) level-1 DCE/RPC Request.
 */
export function buildNetrShareEnumRequest(serverUnc: string, callId = 2): Uint8Array {
  const w = new NdrWriter();
  // [in, string, unique] SRVSVC_HANDLE ServerName
  w.u32(0x00020000); // referent id
  w.conformantString(serverUnc);
  // [in, out] LPSHARE_ENUM_STRUCT InfoStruct { Level=1, SwitchValue=1, ContainerPtr -> {0, NULL} }
  w.u32(1); // Level = 1
  w.u32(1); // Union switch = 1
  w.u32(0x00020004); // Container referent id
  w.u32(0); // EntriesRead = 0
  w.u32(0); // Buffer = NULL
  // [in] DWORD PreferedMaximumLength = MAX_PREFERRED_LENGTH (0xFFFFFFFF)
  w.u32(0xffffffff);
  // [in, out, unique] DWORD* ResumeHandle -> 0
  w.u32(0x00020008);
  w.u32(0);
  return buildDceRpcRequest(callId, SRVSVC_OPNUM.NETR_SHARE_ENUM, w.done());
}

/**
 * Parse a server [MS-SRVS] §3.1.4.8 NetrShareEnum (Opnum 15) level-1 DCE/RPC Response.
 */
export function parseNetrShareEnumResponse(pdu: Uint8Array): RpcShareInfo[] | null {
  if (pdu.length < 24 || pdu[2] !== DCERPC_PTYPE.RESPONSE) return null;
  const r = new NdrReader(pdu.subarray(24));
  try {
    const level = r.u32();
    const switchVal = r.u32();
    if (level !== 1 || switchVal !== 1) return null;
    const containerPtr = r.u32();
    if (containerPtr === 0) return [];
    const entriesRead = r.u32();
    const bufPtr = r.u32();
    if (entriesRead === 0 || bufPtr === 0) return [];
    if (entriesRead > 1024) return null;
    const maxCount = r.u32();
    if (maxCount > 1024) return null;
    // [MS-SRVS] §2.2.4.23 SHARE_INFO_1 array: each element is (netnamePtr, type, remarkPtr)
    const metas: Array<{ hasName: boolean; type: number; hasRemark: boolean }> = [];
    for (let i = 0; i < entriesRead; i++) {
      const namePtr = r.u32();
      const type = r.u32();
      const remarkPtr = r.u32();
      metas.push({ hasName: namePtr !== 0, type, hasRemark: remarkPtr !== 0 });
    }
    const out: RpcShareInfo[] = [];
    for (const m of metas) {
      const name = m.hasName ? r.conformantString() : "";
      const remark = m.hasRemark ? r.conformantString() : "";
      out.push({ name, type: m.type, remark });
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Handle an incoming server-side DCE/RPC PDU on `\PIPE\srvsvc`:
 * - `BIND` / `ALTER_CONTEXT` -> `BIND_ACK`
 * - `REQUEST` Opnum 15 (`NetrShareEnum`) -> level 0 or level 1 share list (routed by `serverUnc`!)
 * - `REQUEST` Opnum 16 (`NetrShareGetInfo`) -> single share info
 * - `REQUEST` Opnum 21 (`NetrServerGetInfo`) -> `SERVER_INFO_101`
 */
export function handleSrvsvcPdu(
  pdu: Uint8Array,
  ctx: {
    readonly defaultServerName: string;
    readonly sharesForServer: (serverUnc: string | null) => readonly RpcShareInfo[];
    readonly serverInfoFor: (serverUnc: string | null) => RpcServerInfo;
  },
): Uint8Array | null {
  if (pdu.length < 16) return null;
  const dv = new DataView(pdu.buffer, pdu.byteOffset, pdu.byteLength);
  const ptype = u8(pdu, 2);
  const callId = dv.getUint32(12, true);

  if (ptype === DCERPC_PTYPE.BIND || ptype === DCERPC_PTYPE.ALTER_CONTEXT) {
    const contextCount = pdu.length >= 25 ? u8(pdu, 24) : 1;
    return buildDceRpcBindAck({ callId, secondaryAddr: "\\PIPE\\srvsvc", contextCount });
  }

  if (ptype !== DCERPC_PTYPE.REQUEST || pdu.length < 24) return null;
  const opnum = dv.getUint16(22, true);
  const stub = pdu.subarray(24);

  if (opnum === SRVSVC_OPNUM.NETR_SHARE_ENUM) {
    let serverUnc: string | null = null;
    let level = 1;
    try {
      const r = new NdrReader(stub);
      const srvPtr = r.u32();
      if (srvPtr !== 0) serverUnc = r.conformantString();
      level = r.u32();
    } catch {
      /* default level 1 */
    }
    const shares = ctx.sharesForServer(serverUnc);
    const w = new NdrWriter();
    const effLevel = level === 0 ? 0 : 1;
    // SHARE_ENUM_STRUCT { Level, SwitchValue, ContainerPtr -> { EntriesRead, BufferPtr } }
    w.u32(effLevel);
    w.u32(effLevel);
    w.u32(0x00020000); // ContainerPtr
    w.u32(shares.length); // EntriesRead
    if (shares.length === 0) {
      w.u32(0); // BufferPtr = NULL
    } else {
      w.u32(0x00020004); // BufferPtr
      w.u32(shares.length); // Conformant array MaxCount
      let refId = 0x00020008;
      for (const s of shares) {
        w.u32(refId);
        refId += 4;
        if (effLevel === 1) {
          w.u32(s.type >>> 0);
          w.u32(refId);
          refId += 4;
        }
      }
      for (const s of shares) {
        w.conformantString(s.name);
        if (effLevel === 1) w.conformantString(s.remark);
      }
    }
    w.u32(shares.length); // TotalEntries
    w.u32(0); // ResumeHandle = NULL
    w.u32(0); // NERR_Success (0)
    return buildDceRpcResponse(callId, w.done());
  }

  if (opnum === SRVSVC_OPNUM.NETR_SHARE_GET_INFO) {
    let serverUnc: string | null = null;
    let netName = "";
    try {
      const r = new NdrReader(stub);
      const srvPtr = r.u32();
      if (srvPtr !== 0) serverUnc = r.conformantString();
      netName = r.conformantString();
    } catch {
      /* ignore */
    }
    const share = ctx
      .sharesForServer(serverUnc)
      .find((s) => s.name.toLowerCase() === netName.toLowerCase());
    const w = new NdrWriter();
    if (!share) {
      w.u32(1); // switch
      w.u32(0); // NULL
      w.u32(2310); // NERR_NetNameNotFound
    } else {
      w.u32(1); // switch = 1
      w.u32(0x00020000); // SHARE_INFO_1*
      w.u32(0x00020004); // shi1_netname
      w.u32(share.type >>> 0);
      w.u32(0x00020008); // shi1_remark
      w.conformantString(share.name);
      w.conformantString(share.remark);
      w.u32(0); // NERR_Success
    }
    return buildDceRpcResponse(callId, w.done());
  }

  if (opnum === SRVSVC_OPNUM.NETR_SERVER_GET_INFO) {
    let serverUnc: string | null = null;
    try {
      const r = new NdrReader(stub);
      const srvPtr = r.u32();
      if (srvPtr !== 0) serverUnc = r.conformantString();
    } catch {
      /* ignore */
    }
    const info = ctx.serverInfoFor(serverUnc);
    const w = new NdrWriter();
    // SERVER_INFO_101 ([MS-SRVS] §2.2.4.5): platform_id=500 (NT), name, ver_major, ver_minor, type, comment
    w.u32(101); // union switch
    w.u32(0x00020000); // SERVER_INFO_101*
    w.u32(500); // PLATFORM_ID_NT
    w.u32(0x00020004); // sv101_name
    w.u32(info.majorVersion);
    w.u32(info.minorVersion);
    w.u32(info.serverType >>> 0);
    w.u32(0x00020008); // sv101_comment
    w.conformantString(info.name || ctx.defaultServerName);
    w.conformantString(info.comment);
    w.u32(0); // NERR_Success
    return buildDceRpcResponse(callId, w.done());
  }

  // Unsupported opnum -> DCE/RPC FAULT (nca_op_rng_error = 0x1c010002)
  const fault = new Uint8Array(16);
  const fdv = new DataView(fault.buffer);
  fdv.setUint32(8, 0x1c010002, true);
  const hdr = buildDceRpcHeader({
    ptype: DCERPC_PTYPE.FAULT,
    flags: 0x03,
    callId,
    fragLen: 16 + fault.length,
  });
  return concatBytes(hdr, fault);
}

// ── RAP ([MS-RAP]) over \PIPE\LANMAN (Windows 95 / 98 / ME) ────────────────

export const RAP_OP = {
  /** [MS-RAP] §2.5.6.1: NetShareEnum */
  NET_SHARE_ENUM: 0x0000,
  /** [MS-RAP] §2.5.5.2: NetServerEnum2 */
  NET_SERVER_ENUM2: 0x0068,
} as const;

/** Build a client [MS-RAP] §2.5.6.1.1 NetShareEnumRequest parameter buffer (InfoLevel=1). */
export function buildRapNetShareEnumRequest(maxRecvBytes = 4096): Uint8Array {
  // RAPOpcode (u16=0) | ParamDesc ("WrLeh\0") | DataDesc ("B13BWz\0") | InfoLevel (u16=1) | RecvBuf (u16)
  const paramDesc = encodeOem("WrLeh\0");
  const dataDesc = encodeOem("B13BWz\0");
  const out = new Uint8Array(2 + paramDesc.length + dataDesc.length + 4);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, RAP_OP.NET_SHARE_ENUM, true);
  out.set(paramDesc, 2);
  out.set(dataDesc, 2 + paramDesc.length);
  const pOff = 2 + paramDesc.length + dataDesc.length;
  dv.setUint16(pOff, 1, true); // InfoLevel = 1
  dv.setUint16(pOff + 2, maxRecvBytes, true);
  return out;
}

/** Parse a server [MS-RAP] §2.5.6.1.2 NetShareEnumResponse (InfoLevel=1). */
export function parseRapNetShareEnumResponse(
  params: Uint8Array,
  data: Uint8Array,
): RpcShareInfo[] | null {
  if (params.length < 8) return null;
  const pdv = new DataView(params.buffer, params.byteOffset, params.byteLength);
  const status = pdv.getUint16(0, true);
  if (status !== 0 && status !== 234) return null; // NERR_Success or ERROR_MORE_DATA
  const convert = pdv.getUint16(2, true);
  const entriesReturned = pdv.getUint16(4, true);
  const ddv = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const out: RpcShareInfo[] = [];
  // [MS-RAP] §2.5.6.3.2 NetShareInfo1: NetworkName(13) + Pad(1) + Type(2) + RemarkOffsetLow(2) + RemarkOffsetHigh(2) = 20 bytes
  for (let i = 0; i < entriesReturned; i++) {
    const off = i * 20;
    if (off + 20 > data.length) break;
    let nameEnd = off;
    while (nameEnd < off + 13 && data[nameEnd] !== 0) nameEnd++;
    const name = decodeOem(data.subarray(off, nameEnd));
    const type = ddv.getUint16(off + 14, true);
    const remarkPtr = ddv.getUint16(off + 16, true);
    const remarkOff = (remarkPtr - convert) & 0xffff;
    let remark = "";
    if (remarkOff > 0 && remarkOff < data.length) {
      let end = remarkOff;
      while (end < data.length && data[end] !== 0) end++;
      remark = decodeOem(data.subarray(remarkOff, end));
    }
    out.push({ name, type, remark });
  }
  return out;
}

/**
 * Handle an incoming server-side RAP request on `\PIPE\LANMAN` ([MS-RAP] §2.5):
 * supports `NetShareEnum` (0x0000) and `NetServerEnum2` (0x0068).
 */
export function handleRapRequest(
  reqParams: Uint8Array,
  ctx: {
    readonly shares: readonly RpcShareInfo[];
    readonly servers: readonly RpcServerInfo[];
  },
): { readonly params: Uint8Array; readonly data: Uint8Array } | null {
  if (reqParams.length < 4) return null;
  const rdv = new DataView(reqParams.buffer, reqParams.byteOffset, reqParams.byteLength);
  const opcode = rdv.getUint16(0, true);
  // Skip ParamDesc and DataDesc NUL-terminated ASCII strings
  let pos = 2;
  while (pos < reqParams.length && reqParams[pos] !== 0) pos++;
  pos++; // skip NUL
  while (pos < reqParams.length && reqParams[pos] !== 0) pos++;
  pos++; // skip NUL

  if (opcode === RAP_OP.NET_SHARE_ENUM) {
    const infoLevel = pos + 2 <= reqParams.length ? rdv.getUint16(pos, true) : 1;
    // [MS-RAP] §2.5.6.3.2: "If the name of the share is longer than 13 bytes,
    // it MUST NOT be included in the enumeration." (<= 12 chars + NUL)
    const eligible = ctx.shares.filter((s) => s.name.length <= 12);
    const entrySize = infoLevel === 0 ? 13 : 20;
    const remarks: Uint8Array[] = [];
    let remarkTotal = 0;
    const remarkOffsets: number[] = [];
    const fixedLen = eligible.length * entrySize;
    for (const s of eligible) {
      remarkOffsets.push(fixedLen + remarkTotal);
      const b = concatBytes(encodeOem(s.remark), Uint8Array.from([0]));
      remarks.push(b);
      remarkTotal += b.length;
    }
    const data = new Uint8Array(infoLevel === 0 ? fixedLen : fixedLen + remarkTotal);
    const ddv = new DataView(data.buffer);
    for (let i = 0; i < eligible.length; i++) {
      const s = eligible[i];
      if (!s) continue;
      const off = i * entrySize;
      const nb = encodeOem(s.name);
      data.set(nb.subarray(0, 12), off);
      if (infoLevel !== 0) {
        ddv.setUint16(off + 14, s.type & 0xffff, true);
        ddv.setUint16(off + 16, (remarkOffsets[i] ?? 0) & 0xffff, true);
        ddv.setUint16(off + 18, 0, true);
      }
    }
    if (infoLevel !== 0) {
      let rp = fixedLen;
      for (const b of remarks) {
        data.set(b, rp);
        rp += b.length;
      }
    }
    // RAPOutParams: Status (u16=0) | Convert (u16=0) | EntriesReturned (u16) | EntriesAvailable (u16)
    const params = new Uint8Array(8);
    const pdv = new DataView(params.buffer);
    pdv.setUint16(0, 0, true);
    pdv.setUint16(2, 0, true);
    pdv.setUint16(4, eligible.length, true);
    pdv.setUint16(6, eligible.length, true);
    return { params, data };
  }

  if (opcode === RAP_OP.NET_SERVER_ENUM2) {
    const infoLevel = pos + 2 <= reqParams.length ? rdv.getUint16(pos, true) : 1;
    // [MS-RAP] §2.5.5.2.2: NetServerInfo0 = 16 bytes, NetServerInfo1 = 26 bytes
    // (Name[16], VersionMajor[1], VersionMinor[1], Type[4], CommentOffset[4])
    const entrySize = infoLevel === 0 ? 16 : 26;
    const fixedLen = ctx.servers.length * entrySize;
    const comments: Uint8Array[] = [];
    const commentOffsets: number[] = [];
    let commentTotal = 0;
    for (const srv of ctx.servers) {
      commentOffsets.push(fixedLen + commentTotal);
      const b = concatBytes(encodeOem(srv.comment), Uint8Array.from([0]));
      comments.push(b);
      commentTotal += b.length;
    }
    const data = new Uint8Array(infoLevel === 0 ? fixedLen : fixedLen + commentTotal);
    const ddv = new DataView(data.buffer);
    for (let i = 0; i < ctx.servers.length; i++) {
      const srv = ctx.servers[i];
      if (!srv) continue;
      const off = i * entrySize;
      const nb = encodeOem(srv.name.toUpperCase().slice(0, 15));
      data.set(nb, off);
      if (infoLevel !== 0) {
        data[off + 16] = srv.majorVersion & 0xff;
        data[off + 17] = srv.minorVersion & 0xff;
        ddv.setUint32(off + 18, srv.serverType >>> 0, true);
        ddv.setUint32(off + 22, (commentOffsets[i] ?? 0) >>> 0, true);
      }
    }
    if (infoLevel !== 0) {
      let cp = fixedLen;
      for (const b of comments) {
        data.set(b, cp);
        cp += b.length;
      }
    }
    const params = new Uint8Array(8);
    const pdv = new DataView(params.buffer);
    pdv.setUint16(0, 0, true);
    pdv.setUint16(2, 0, true);
    pdv.setUint16(4, ctx.servers.length, true);
    pdv.setUint16(6, ctx.servers.length, true);
    return { params, data };
  }

  return null;
}
