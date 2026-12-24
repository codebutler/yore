// SMB1 / CIFS wire codecs ([MS-CIFS] & [MS-SMB]) and SMB1 server connection
// handler supporting Windows 95/98/ME (LANMAN / NT LM 0.12 OEM, RAP \PIPE\LANMAN)
// and Windows NT4/2000/XP (NT LM 0.12 Unicode, Extended Security SPNEGO/NTLMSSP,
// DCE/RPC \PIPE\srvsvc).
//
// All wire-format constants, headers, and algorithms below quote verbatim from
// [MS-CIFS] (v20251121) and [MS-SMB] (v20260114) in research/smb-specs/.

import {
  concatBytes,
  decodeOem,
  decodeUtf16Le,
  encodeOem,
  encodeUtf16Le,
  FILE_ATTR,
  filetimeToUnixMs,
  NTSTATUS,
  u8,
  unixMsToFiletime,
} from "./types.ts";
import {
  buildNtlmChallenge,
  encodeSpnegoNegTokenResp,
  encodeSpnegoServerInit,
  OID_NTLMSSP,
  parseNtlmMessage,
  SPNEGO_STATE,
  unwrapSpnegoOrRawNtlm,
} from "./ntlm.ts";
import { parseUncSharePath } from "./names.ts";
import { handleRapRequest, handleSrvsvcPdu, type RpcServerInfo, type RpcShareInfo } from "./rpc.ts";
import {
  ACCESS_MASK,
  CREATE_ACTION,
  CREATE_DISP,
  CREATE_OPT,
  SmbStatusError,
  type SmbFileStat,
} from "./shares.ts";
import {
  encodeFileAllInfo,
  encodeFileBasicInfo,
  encodeFileNetworkOpenInfo,
  encodeFileStandardInfo,
  encodeFsAttributeInfo,
  encodeFsDeviceInfo,
  encodeFsFullSizeInfo,
  encodeFsSizeInfo,
  encodeFsVolumeInfo,
  type SmbLock,
  type SmbServerBackend,
} from "./smb2.ts";

// ---------------------------------------------------------------------------
// [MS-CIFS] §2.2.3.1 SMB Header & Command Codes
// ---------------------------------------------------------------------------

/**
 * [MS-CIFS] Section 2.2.3.1:
 * "Protocol (4 bytes): This field MUST contain the 4-byte literal string
 * '\xFF', 'S', 'M', 'B', with the letters represented by their respective ASCII
 * values in the order shown."
 */
export const SMB1_PROTOCOL_ID = 0x424d53ff;
export const SMB1_HEADER_SIZE = 32;

/** [MS-CIFS] Section 2.2.2.1 SMB Command Codes. */
export const SMB1_CMD = {
  CREATE_DIRECTORY: 0x00,
  DELETE_DIRECTORY: 0x01,
  CLOSE: 0x04,
  FLUSH: 0x05,
  DELETE: 0x06,
  RENAME: 0x07,
  QUERY_INFORMATION: 0x08,
  SET_INFORMATION: 0x09,
  READ: 0x0a,
  WRITE: 0x0b,
  CHECK_DIRECTORY: 0x10,
  SET_INFORMATION2: 0x22,
  QUERY_INFORMATION2: 0x23,
  LOCKING_ANDX: 0x24,
  TRANSACTION: 0x25,
  ECHO: 0x2b,
  OPEN_ANDX: 0x2d,
  READ_ANDX: 0x2e,
  WRITE_ANDX: 0x2f,
  TRANSACTION2: 0x32,
  FIND_CLOSE2: 0x34,
  TREE_DISCONNECT: 0x71,
  NEGOTIATE: 0x72,
  SESSION_SETUP_ANDX: 0x73,
  LOGOFF_ANDX: 0x74,
  TREE_CONNECT_ANDX: 0x75,
  QUERY_INFORMATION_DISK: 0x80,
  NT_TRANSACT: 0xa0,
  NT_CREATE_ANDX: 0xa2,
  NO_ANDX_COMMAND: 0xff,
} as const;

/** [MS-CIFS] Section 2.2.3.1 Flags. */
export const SMB1_FLAGS = {
  CASE_INSENSITIVE: 0x08,
  CANONICALIZED_PATHS: 0x10,
  REPLY: 0x80,
} as const;

/** [MS-CIFS] Section 2.2.3.1 Flags2. */
export const SMB1_FLAGS2 = {
  LONG_NAMES: 0x0001,
  EAS: 0x0002,
  EXTENDED_SECURITY: 0x0800,
  IS_LONG_NAME: 0x0040,
  NT_STATUS: 0x4000,
  UNICODE: 0x8000,
} as const;

/** [MS-CIFS] §2.2.4.52.2 & [MS-SMB] §2.2.4.5.2 Server Capabilities. */
export const SMB1_CAP = {
  RAW_MODE: 0x00000001,
  UNICODE: 0x00000004,
  LARGE_FILES: 0x00000008,
  NT_SMBS: 0x00000010,
  RPC_REMOTE_APIS: 0x00000020,
  STATUS32: 0x00000040,
  LEVEL_II_OPLOCKS: 0x00000080,
  LOCK_AND_READ: 0x00000100,
  NT_FIND: 0x00000200,
  INFOLEVEL_PASSTHRU: 0x00002000,
  LARGE_READX: 0x00004000,
  LARGE_WRITEX: 0x00008000,
  EXTENDED_SECURITY: 0x80000000,
} as const;

/** [MS-CIFS] Section 2.2.6 TRANSACTION2 Subcommands. */
export const TRANS2_SUB = {
  FIND_FIRST2: 0x0001,
  FIND_NEXT2: 0x0002,
  QUERY_FS_INFO: 0x0003,
  QUERY_PATH_INFO: 0x0005,
  SET_PATH_INFO: 0x0006,
  QUERY_FILE_INFO: 0x0007,
  SET_FILE_INFO: 0x0008,
} as const;

/** [MS-CIFS] Section 2.2.5 Named Pipe Transaction Subcommands. */
export const TRANS_NMPIPE_SUB = {
  SET_STATE: 0x0001,
  TRANSACT: 0x0026,
} as const;

/** [MS-CIFS] §2.2.2.3.1 FIND_FIRST2 Information Levels. */
export const SMB1_FIND_INFO = {
  STANDARD: 0x0001,
  QUERY_EA_SIZE: 0x0002,
  DIRECTORY_INFO: 0x0101,
  FULL_DIRECTORY_INFO: 0x0102,
  NAMES_INFO: 0x0103,
  BOTH_DIRECTORY_INFO: 0x0104,
  ID_FULL_DIRECTORY_INFO: 0x0105,
  ID_BOTH_DIRECTORY_INFO: 0x0106,
} as const;

/** [MS-CIFS] §2.2.2.3.2 QUERY_FS_INFORMATION Levels. */
export const SMB1_FS_INFO = {
  ALLOCATION: 0x0001,
  VOLUME: 0x0002,
  QUERY_VOLUME_INFO: 0x0102,
  QUERY_SIZE_INFO: 0x0103,
  QUERY_DEVICE_INFO: 0x0104,
  QUERY_ATTRIBUTE_INFO: 0x0105,
  PASSTHRU_VOLUME: 0x03e9, // 1001
  PASSTHRU_SIZE: 0x03eb, // 1003
  PASSTHRU_DEVICE: 0x03ec, // 1004
  PASSTHRU_ATTRIBUTE: 0x03ed, // 1005
  PASSTHRU_FULL_SIZE: 0x03ef, // 1007
} as const;

/** [MS-CIFS] §2.2.2.3.3 & §2.2.2.3.4 QUERY/SET PATH/FILE INFO Levels. */
export const SMB1_FILE_INFO = {
  STANDARD: 0x0001,
  QUERY_EA_SIZE: 0x0002,
  QUERY_BASIC_INFO: 0x0101,
  QUERY_STANDARD_INFO: 0x0102,
  QUERY_EA_INFO: 0x0103,
  QUERY_NAME_INFO: 0x0104,
  QUERY_ALL_INFO: 0x0107,
  QUERY_ALT_NAME_INFO: 0x0108,
  QUERY_STREAM_INFO: 0x0109,
  SET_BASIC_INFO: 0x0101,
  SET_DISPOSITION_INFO: 0x0102,
  SET_ALLOCATION_INFO: 0x0103,
  SET_EOF_INFO: 0x0104,
  PASSTHRU_BASIC: 0x03ec, // 1004
  PASSTHRU_STANDARD: 0x03ed, // 1005
  PASSTHRU_INTERNAL: 0x03ee, // 1006
  PASSTHRU_EA: 0x03ef, // 1007
  PASSTHRU_ACCESS: 0x03f0, // 1008
  PASSTHRU_NAME: 0x03f1, // 1009
  PASSTHRU_RENAME: 0x03f2, // 1010
  PASSTHRU_DISPOSITION: 0x03f5, // 1013
  PASSTHRU_POSITION: 0x03f6, // 1014
  PASSTHRU_MODE: 0x03f8, // 1016
  PASSTHRU_ALIGNMENT: 0x03f9, // 1017
  PASSTHRU_ALL: 0x03fa, // 1018
  PASSTHRU_ALLOCATION: 0x03fb, // 1019
  PASSTHRU_EOF: 0x03fc, // 1020
  PASSTHRU_ALT_NAME: 0x03fd, // 1021
  PASSTHRU_STREAM: 0x03fe, // 1022
  PASSTHRU_COMPRESSION: 0x0404, // 1028
  PASSTHRU_NETWORK_OPEN: 0x040a, // 1034
  PASSTHRU_ATTR_TAG: 0x040b, // 1035
} as const;

export interface Smb1Header {
  readonly command: number;
  readonly status: number;
  readonly flags: number;
  readonly flags2: number;
  readonly pidHigh: number;
  readonly tid: number;
  readonly pidLow: number;
  readonly uid: number;
  readonly mid: number;
}

export function isSmb1Packet(buf: Uint8Array): boolean {
  return (
    buf.length >= SMB1_HEADER_SIZE &&
    new DataView(buf.buffer, buf.byteOffset, 4).getUint32(0, true) === SMB1_PROTOCOL_ID
  );
}

/** Parse a 32-byte SMB1 header ([MS-CIFS] §2.2.3.1). */
export function parseSmb1Header(buf: Uint8Array): Smb1Header | null {
  if (!isSmb1Packet(buf)) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, SMB1_HEADER_SIZE);
  return {
    command: u8(buf, 4),
    status: dv.getUint32(5, true),
    flags: u8(buf, 9),
    flags2: dv.getUint16(10, true),
    pidHigh: dv.getUint16(12, true),
    tid: dv.getUint16(24, true),
    pidLow: dv.getUint16(26, true),
    uid: dv.getUint16(28, true),
    mid: dv.getUint16(30, true),
  };
}

/** Encode a 32-byte SMB1 header ([MS-CIFS] §2.2.3.1). */
export function encodeSmb1Header(opts: {
  readonly command: number;
  readonly status?: number;
  readonly flags?: number;
  readonly flags2?: number;
  readonly pidHigh?: number;
  readonly tid?: number;
  readonly pidLow?: number;
  readonly uid?: number;
  readonly mid?: number;
}): Uint8Array {
  const out = new Uint8Array(SMB1_HEADER_SIZE);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, SMB1_PROTOCOL_ID, true);
  out[4] = opts.command & 0xff;
  dv.setUint32(5, (opts.status ?? 0) >>> 0, true);
  out[9] = (opts.flags ?? 0) & 0xff;
  dv.setUint16(10, (opts.flags2 ?? 0) & 0xffff, true);
  dv.setUint16(12, (opts.pidHigh ?? 0) & 0xffff, true);
  dv.setUint16(24, (opts.tid ?? 0) & 0xffff, true);
  dv.setUint16(26, (opts.pidLow ?? 0) & 0xffff, true);
  dv.setUint16(28, (opts.uid ?? 0) & 0xffff, true);
  dv.setUint16(30, (opts.mid ?? 0) & 0xffff, true);
  return out;
}

/** Build an SMB1 packet from header + parameter words + data bytes. */
export function buildSmb1Packet(hdr: Uint8Array, words: Uint8Array, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(SMB1_HEADER_SIZE + 1 + words.length + 2 + data.length);
  out.set(hdr, 0);
  out[SMB1_HEADER_SIZE] = (words.length >> 1) & 0xff;
  out.set(words, SMB1_HEADER_SIZE + 1);
  const bcOff = SMB1_HEADER_SIZE + 1 + words.length;
  new DataView(out.buffer).setUint16(bcOff, data.length, true);
  out.set(data, bcOff + 2);
  return out;
}

/** Map NTSTATUS to classic 32-bit DOS error (ErrorClass | ErrorCode<<16) for Win9x clients without SMB_FLAGS2_NT_STATUS. */
function ntStatusToDosError(status: number): number {
  const mk = (cls: number, code: number) => ((cls & 0xff) | ((code & 0xffff) << 16)) >>> 0;
  switch (status) {
    case NTSTATUS.SUCCESS:
      return 0;
    case NTSTATUS.OBJECT_NAME_NOT_FOUND:
    case NTSTATUS.NO_SUCH_FILE:
      return mk(0x01, 2); // ERRDOS / ERRbadfile
    case NTSTATUS.OBJECT_PATH_NOT_FOUND:
    case NTSTATUS.NOT_A_DIRECTORY:
      return mk(0x01, 3); // ERRDOS / ERRbadpath
    case NTSTATUS.ACCESS_DENIED:
    case NTSTATUS.MEDIA_WRITE_PROTECTED:
      return mk(0x01, 5); // ERRDOS / ERRnoaccess
    case NTSTATUS.INVALID_HANDLE:
    case NTSTATUS.FILE_CLOSED:
      return mk(0x01, 6); // ERRDOS / ERRbadfid
    case NTSTATUS.NO_MORE_FILES:
      return mk(0x01, 18); // ERRDOS / ERRnomorefiles
    case NTSTATUS.SHARING_VIOLATION:
      return mk(0x01, 32); // ERRDOS / ERRbadshare
    case NTSTATUS.LOCK_NOT_GRANTED:
    case NTSTATUS.FILE_LOCK_CONFLICT:
      return mk(0x01, 33); // ERRDOS / ERRlock
    case NTSTATUS.DIRECTORY_NOT_EMPTY:
      return mk(0x01, 145); // ERRDOS / ERROR_DIR_NOT_EMPTY
    case NTSTATUS.RANGE_NOT_LOCKED:
      return mk(0x01, 158); // ERRDOS / ERROR_NOT_LOCKED
    case NTSTATUS.OBJECT_NAME_COLLISION:
      return mk(0x01, 80); // ERRDOS / ERRfilexists
    case NTSTATUS.BAD_NETWORK_NAME:
    case NTSTATUS.NETWORK_NAME_DELETED:
      return mk(0x02, 6); // ERRSRV / ERRinvnetname
    case NTSTATUS.LOGON_FAILURE:
      return mk(0x02, 2); // ERRSRV / ERRbadpw
    case NTSTATUS.DISK_FULL:
      return mk(0x03, 39); // ERRHRD / ERRdiskfull
    default:
      return mk(0x02, 1); // ERRSRV / ERRerror
  }
}

/** Read a null-terminated SMB_STRING (UTF-16LE when unicode=true, OEM otherwise). */
function readSmbString(
  buf: Uint8Array,
  offset: number,
  unicode: boolean,
  packetBaseOffset = 0,
): { readonly text: string; readonly nextOffset: number } {
  let off = offset;
  if (unicode) {
    // [MS-CIFS] §2.2.1.1: Unicode strings are aligned to a 2-byte boundary from start of SMB header.
    if (((packetBaseOffset + off) & 1) !== 0 && off < buf.length) off++;
    let end = off;
    while (end + 1 < buf.length && (u8(buf, end) !== 0 || u8(buf, end + 1) !== 0)) {
      end += 2;
    }
    const text = decodeUtf16Le(buf.subarray(off, end));
    return { text, nextOffset: Math.min(buf.length, end + 2) };
  }
  let end = off;
  while (end < buf.length && u8(buf, end) !== 0) end++;
  const text = decodeOem(buf.subarray(off, end));
  return { text, nextOffset: Math.min(buf.length, end + 1) };
}

/** Encode a null-terminated SMB_STRING (UTF-16LE with optional 1-byte pad if needed, or OEM). */
function encodeSmbString(text: string, unicode: boolean, alignOdd = false): Uint8Array {
  if (!unicode) return concatBytes(encodeOem(text), Uint8Array.from([0]));
  const raw = encodeUtf16Le(text);
  const pad = alignOdd ? 1 : 0;
  const out = new Uint8Array(pad + raw.length + 2);
  out.set(raw, pad);
  return out;
}

/** Encode DOS Date (2 bytes) + DOS Time (2 bytes) per [MS-CIFS] §2.2.1.4. */
function encodeDosDateTime(ms: number): { readonly date: number; readonly time: number } {
  const d = new Date(ms || Date.now());
  const yr = Math.max(0, Math.min(127, d.getUTCFullYear() - 1980));
  const date = (yr << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate();
  const time = (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1);
  return { date, time };
}

/**
 * Parse the dialect strings from an SMB1 `SMB_COM_NEGOTIATE` (0x72) request
 * ([MS-CIFS] §2.2.4.52.1). Returns null if the packet is not SMB_COM_NEGOTIATE.
 */
export function parseSmb1NegotiateDialects(buf: Uint8Array): string[] | null {
  const hdr = parseSmb1Header(buf);
  if (!hdr || hdr.command !== SMB1_CMD.NEGOTIATE) return null;
  if (buf.length < SMB1_HEADER_SIZE + 3) return null;
  const wc = u8(buf, SMB1_HEADER_SIZE);
  const bcOff = SMB1_HEADER_SIZE + 1 + wc * 2;
  if (bcOff + 2 > buf.length) return null;
  const bc = new DataView(buf.buffer, buf.byteOffset + bcOff, 2).getUint16(0, true);
  const end = Math.min(buf.length, bcOff + 2 + bc);
  const dialects: string[] = [];
  let off = bcOff + 2;
  while (off < end) {
    const fmt = u8(buf, off++);
    if (fmt !== 0x02) break;
    let sEnd = off;
    while (sEnd < end && u8(buf, sEnd) !== 0) sEnd++;
    dialects.push(decodeOem(buf.subarray(off, sEnd)));
    off = sEnd + 1;
  }
  return dialects;
}

// ---------------------------------------------------------------------------
// Shared SMB1 Client Request Builders (reused by Phase 3 SmbClient)
// ---------------------------------------------------------------------------

/** Build an SMB1 `SMB_COM_NEGOTIATE` request ([MS-CIFS] §2.2.4.52.1). */
export function buildSmb1NegotiateRequest(
  dialects: readonly string[] = ["NT LM 0.12"],
  mid = 1,
): Uint8Array {
  const parts: Uint8Array[] = [];
  for (const d of dialects) {
    parts.push(Uint8Array.from([0x02]), encodeOem(d), Uint8Array.from([0x00]));
  }
  const hdr = encodeSmb1Header({
    command: SMB1_CMD.NEGOTIATE,
    flags: SMB1_FLAGS.CASE_INSENSITIVE | SMB1_FLAGS.CANONICALIZED_PATHS,
    flags2:
      SMB1_FLAGS2.LONG_NAMES |
      SMB1_FLAGS2.EXTENDED_SECURITY |
      SMB1_FLAGS2.NT_STATUS |
      SMB1_FLAGS2.UNICODE,
    mid,
  });
  return buildSmb1Packet(hdr, new Uint8Array(0), concatBytes(...parts));
}

/** Build a non-extended SMB1 `SMB_COM_SESSION_SETUP_ANDX` request (WordCount=13, Win9x/NT4 compatible). */
export function buildSmb1SessionSetupRequest(opts: {
  readonly mid: number;
  readonly accountName?: string;
  readonly primaryDomain?: string;
  readonly ansiPassword?: Uint8Array;
  readonly unicodePassword?: Uint8Array;
  readonly unicode?: boolean;
  /** Later requests may carry Unicode names, whatever this one's strings are. */
  readonly unicodeNames?: boolean;
}): Uint8Array {
  const unicode = opts.unicode ?? false;
  const ansiPw = opts.ansiPassword ?? new Uint8Array(0);
  const uniPw = opts.unicodePassword ?? new Uint8Array(0);
  const words = new Uint8Array(26);
  const dv = new DataView(words.buffer);
  words[0] = SMB1_CMD.NO_ANDX_COMMAND;
  dv.setUint16(4, 16644, true); // MaxBufferSize
  dv.setUint16(6, 50, true); // MaxMpxCount
  dv.setUint16(8, 1, true); // VcNumber
  dv.setUint16(14, ansiPw.length, true); // OEMPasswordLen
  dv.setUint16(16, uniPw.length, true); // UnicodePasswordLen
  const names = unicode || opts.unicodeNames ? SMB1_CAP.UNICODE : 0;
  dv.setUint32(22, SMB1_CAP.NT_SMBS | SMB1_CAP.STATUS32 | names, true);
  const data = concatBytes(
    ansiPw,
    uniPw,
    encodeSmbString(opts.accountName ?? "", unicode, false),
    encodeSmbString(opts.primaryDomain ?? "WORKGROUP", unicode, false),
    encodeSmbString("Yore", unicode, false),
    encodeSmbString("Yore SMB", unicode, false),
  );
  const hdr = encodeSmb1Header({
    command: SMB1_CMD.SESSION_SETUP_ANDX,
    flags: SMB1_FLAGS.CASE_INSENSITIVE | SMB1_FLAGS.CANONICALIZED_PATHS,
    flags2: SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.NT_STATUS | (unicode ? SMB1_FLAGS2.UNICODE : 0),
    mid: opts.mid,
  });
  return buildSmb1Packet(hdr, words, data);
}

/**
 * Build an Extended Security SMB1 `SMB_COM_SESSION_SETUP_ANDX` request
 * ([MS-SMB] §2.2.4.6.1, WordCount = 12).
 *
 * [MS-SMB] Section 2.2.4.6.1:
 * "When extended security is being used (see section 3.2.4.2.4), the request
 * MUST take the following form. Aside from the SecurityBlobLength field, the
 * additional capabilities used in the Capabilities field, and the ByteCount
 * and SecurityBlob fields, all other fields are as specified in [MS-CIFS]
 * section 2.2.4.53.1."
 */
export function buildSmb1ExtSessionSetupRequest(opts: {
  readonly mid: number;
  readonly uid?: number;
  readonly sessionKey?: number;
  readonly securityBlob: Uint8Array;
  readonly unicode?: boolean;
  /** Later requests may carry Unicode names, whatever this one's strings are. */
  readonly unicodeNames?: boolean;
}): Uint8Array {
  const unicode = opts.unicode ?? false;
  const words = new Uint8Array(24); // WordCount = 12
  const dv = new DataView(words.buffer);
  words[0] = SMB1_CMD.NO_ANDX_COMMAND;
  dv.setUint16(4, 16644, true); // MaxBufferSize
  dv.setUint16(6, 50, true); // MaxMpxCount
  dv.setUint16(8, 1, true); // VcNumber
  dv.setUint32(10, (opts.sessionKey ?? 0) >>> 0, true); // SessionKey
  dv.setUint16(14, opts.securityBlob.length, true); // SecurityBlobLength
  dv.setUint32(16, 0, true); // Reserved
  const caps =
    SMB1_CAP.NT_SMBS |
    SMB1_CAP.STATUS32 |
    SMB1_CAP.EXTENDED_SECURITY |
    (unicode || opts.unicodeNames ? SMB1_CAP.UNICODE : 0);
  dv.setUint32(20, caps >>> 0, true); // Capabilities

  // [MS-SMB] §2.2.4.6.1: SecurityBlob followed by optional Pad (for Unicode), NativeOS, NativeLanMan.
  const baseOff = SMB1_HEADER_SIZE + 1 + words.length + 2 + opts.securityBlob.length;
  const padOdd = unicode && (baseOff & 1) !== 0;
  const data = concatBytes(
    opts.securityBlob,
    encodeSmbString("Yore", unicode, padOdd),
    encodeSmbString("Yore SMB", unicode, false),
  );
  const hdr = encodeSmb1Header({
    command: SMB1_CMD.SESSION_SETUP_ANDX,
    flags: SMB1_FLAGS.CASE_INSENSITIVE | SMB1_FLAGS.CANONICALIZED_PATHS,
    flags2:
      SMB1_FLAGS2.LONG_NAMES |
      SMB1_FLAGS2.EXTENDED_SECURITY |
      SMB1_FLAGS2.NT_STATUS |
      (unicode ? SMB1_FLAGS2.UNICODE : 0),
    uid: opts.uid ?? 0,
    mid: opts.mid,
  });
  return buildSmb1Packet(hdr, words, data);
}

/**
 * Parse an Extended Security SMB1 `SMB_COM_SESSION_SETUP_ANDX` response
 * ([MS-SMB] §2.2.4.6.2, WordCount = 4).
 *
 * [MS-SMB] Section 2.2.4.6.2:
 * "When extended security is being used (see section 3.2.4.2.4), a successful
 * response MUST take the following form. ... WordCount (1 byte): This field
 * MUST be 0x04. ... SecurityBlobLength (2 bytes): The length, in bytes, of
 * the SecurityBlob field."
 */
export function parseSmb1ExtSessionSetupResponse(packet: Uint8Array): {
  readonly hdr: Smb1Header;
  readonly action: number;
  readonly securityBlob: Uint8Array;
} | null {
  const hdr = parseSmb1Header(packet);
  if (!hdr) return null;
  if (packet.length < SMB1_HEADER_SIZE + 3) return null;
  const wc = u8(packet, SMB1_HEADER_SIZE);
  const bcOff = SMB1_HEADER_SIZE + 1 + wc * 2;
  if (wc < 4 || bcOff + 2 > packet.length) {
    return { hdr, action: 0, securityBlob: new Uint8Array(0) };
  }
  const dv = new DataView(packet.buffer, packet.byteOffset + SMB1_HEADER_SIZE + 1);
  const action = dv.getUint16(4, true);
  const secLen = dv.getUint16(6, true);
  const dataOff = bcOff + 2;
  const securityBlob =
    secLen > 0 && dataOff + secLen <= packet.length
      ? packet.slice(dataOff, dataOff + secLen)
      : new Uint8Array(0);
  return { hdr, action, securityBlob };
}

/** Build an SMB1 `SMB_COM_TREE_CONNECT_ANDX` request ([MS-CIFS] §2.2.4.55.1). */
export function buildSmb1TreeConnectRequest(opts: {
  readonly uid: number;
  readonly mid: number;
  readonly path: string;
  readonly service?: string;
  readonly password?: Uint8Array;
  readonly unicode?: boolean;
}): Uint8Array {
  const unicode = opts.unicode ?? false;
  const pw = opts.password ?? Uint8Array.from([0x00]);
  const words = new Uint8Array(8);
  const dv = new DataView(words.buffer);
  words[0] = SMB1_CMD.NO_ANDX_COMMAND;
  dv.setUint16(6, pw.length, true); // PasswordLength
  const pathPad = unicode && ((SMB1_HEADER_SIZE + 1 + words.length + 2 + pw.length) & 1) !== 0;
  const data = concatBytes(
    pw,
    encodeSmbString(opts.path, unicode, pathPad),
    encodeOem(opts.service ?? "?????"),
    Uint8Array.from([0x00]),
  );
  const hdr = encodeSmb1Header({
    command: SMB1_CMD.TREE_CONNECT_ANDX,
    flags: SMB1_FLAGS.CASE_INSENSITIVE | SMB1_FLAGS.CANONICALIZED_PATHS,
    flags2: SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.NT_STATUS | (unicode ? SMB1_FLAGS2.UNICODE : 0),
    uid: opts.uid,
    mid: opts.mid,
  });
  return buildSmb1Packet(hdr, words, data);
}

/** Build an SMB1 `SMB_COM_TRANSACTION` request (used for RAP `\PIPE\LANMAN` and DCE/RPC). */
export function buildSmb1TransactionRequest(opts: {
  readonly uid: number;
  readonly tid: number;
  readonly mid: number;
  readonly name: string;
  readonly params: Uint8Array;
  readonly data?: Uint8Array;
  readonly setup?: readonly number[];
  readonly maxParamCount?: number;
  readonly maxDataCount?: number;
}): Uint8Array {
  const dataBytes = opts.data ?? new Uint8Array(0);
  const setup = opts.setup ?? [];
  const words = new Uint8Array((14 + setup.length) * 2);
  const dv = new DataView(words.buffer);
  const nameBytes = concatBytes(encodeOem(opts.name), Uint8Array.from([0x00]));
  const baseDataOff = SMB1_HEADER_SIZE + 1 + words.length + 2;
  const paramOff = baseDataOff + nameBytes.length;
  const dataOff = paramOff + opts.params.length;
  dv.setUint16(0, opts.params.length, true); // TotalParameterCount
  dv.setUint16(2, dataBytes.length, true); // TotalDataCount
  dv.setUint16(4, opts.maxParamCount ?? 1024, true); // MaxParameterCount
  dv.setUint16(6, opts.maxDataCount ?? 16384, true); // MaxDataCount
  words[8] = 0; // MaxSetupCount
  dv.setUint16(18, opts.params.length, true); // ParameterCount
  dv.setUint16(20, paramOff, true); // ParameterOffset
  dv.setUint16(22, dataBytes.length, true); // DataCount
  dv.setUint16(24, dataOff, true); // DataOffset
  words[26] = setup.length; // SetupCount
  for (let i = 0; i < setup.length; i++) {
    dv.setUint16(28 + i * 2, setup[i] ?? 0, true);
  }
  const hdr = encodeSmb1Header({
    command: SMB1_CMD.TRANSACTION,
    flags: SMB1_FLAGS.CASE_INSENSITIVE | SMB1_FLAGS.CANONICALIZED_PATHS,
    flags2: SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.NT_STATUS,
    uid: opts.uid,
    tid: opts.tid,
    mid: opts.mid,
  });
  return buildSmb1Packet(hdr, words, concatBytes(nameBytes, opts.params, dataBytes));
}

/** Build an SMB1 `SMB_COM_TRANSACTION2` request ([MS-CIFS] §2.2.4.46.1). */
export function buildSmb1Trans2Request(opts: {
  readonly uid: number;
  readonly tid: number;
  readonly mid: number;
  readonly subcommand: number;
  readonly params: Uint8Array;
  readonly data?: Uint8Array;
  readonly maxDataCount?: number;
  readonly unicode?: boolean;
}): Uint8Array {
  const dataBytes = opts.data ?? new Uint8Array(0);
  const words = new Uint8Array(30); // WordCount = 15
  const dv = new DataView(words.buffer);
  const paramOff = SMB1_HEADER_SIZE + 1 + words.length + 2 + 1; // 1 byte pad
  const dataOff = paramOff + opts.params.length;
  dv.setUint16(0, opts.params.length, true); // TotalParameterCount
  dv.setUint16(2, dataBytes.length, true); // TotalDataCount
  dv.setUint16(4, 1024, true); // MaxParameterCount
  dv.setUint16(6, opts.maxDataCount ?? 16384, true); // MaxDataCount
  dv.setUint16(18, opts.params.length, true); // ParameterCount
  dv.setUint16(20, paramOff, true); // ParameterOffset
  dv.setUint16(22, dataBytes.length, true); // DataCount
  dv.setUint16(24, dataBytes.length > 0 ? dataOff : 0, true); // DataOffset
  words[26] = 1; // SetupCount
  dv.setUint16(28, opts.subcommand, true);
  const hdr = encodeSmb1Header({
    command: SMB1_CMD.TRANSACTION2,
    flags: SMB1_FLAGS.CASE_INSENSITIVE | SMB1_FLAGS.CANONICALIZED_PATHS,
    flags2:
      SMB1_FLAGS2.LONG_NAMES | SMB1_FLAGS2.NT_STATUS | (opts.unicode ? SMB1_FLAGS2.UNICODE : 0),
    uid: opts.uid,
    tid: opts.tid,
    mid: opts.mid,
  });
  return buildSmb1Packet(hdr, words, concatBytes(Uint8Array.from([0]), opts.params, dataBytes));
}

/** Parse parameter & data payloads from an SMB1 TRANSACTION or TRANSACTION2 response. */
export function parseSmb1TransResponse(packet: Uint8Array): {
  readonly params: Uint8Array;
  readonly data: Uint8Array;
} | null {
  if (packet.length < SMB1_HEADER_SIZE + 21) return null;
  const wc = u8(packet, SMB1_HEADER_SIZE);
  if (wc < 10) return null;
  const dv = new DataView(packet.buffer, packet.byteOffset + SMB1_HEADER_SIZE + 1);
  const paramCount = dv.getUint16(6, true);
  const paramOff = dv.getUint16(8, true);
  const dataCount = dv.getUint16(12, true);
  const dataOff = dv.getUint16(14, true);
  const params =
    paramCount > 0 && paramOff + paramCount <= packet.length
      ? packet.slice(paramOff, paramOff + paramCount)
      : new Uint8Array(0);
  const data =
    dataCount > 0 && dataOff + dataCount <= packet.length
      ? packet.slice(dataOff, dataOff + dataCount)
      : new Uint8Array(0);
  return { params, data };
}

// ---------------------------------------------------------------------------
// SMB1 Server Connection State Machine ([MS-CIFS] & [MS-SMB])
// ---------------------------------------------------------------------------

interface Smb1Session {
  readonly uid: number;
  readonly key: string;
  readonly serverChallenge: Uint8Array;
  authenticated: boolean;
}

interface Smb1Tree {
  readonly tid: number;
  readonly uid: number;
  readonly serverName: string | null;
  readonly shareName: string;
  readonly isIpc: boolean;
  readonly readOnly: boolean;
}

interface Smb1Open {
  readonly fid: number;
  readonly tid: number;
  readonly uid: number;
  readonly relName: string;
  readonly isPipe: boolean;
  readonly pipeName: string;
  readonly hostHandleId: number | null;
  readonly desiredAccess: number;
  deletePending: boolean;
  pipeOutQueue: Uint8Array[];
}

interface Smb1Search {
  readonly sid: number;
  readonly tid: number;
  readonly hostHandleId: number;
  readonly pattern: string;
  readonly entries: readonly SmbFileStat[];
  cursor: number;
}

/** What one answer to a read may hold: NetBIOS counts 17 bits, headers too. */
const MOST_READ = 0x1fc00;

export class Smb1ServerConnection {
  readonly #backend: SmbServerBackend;
  readonly #connId: string;
  readonly #calledServerName: string | null;
  readonly #serverListProvider?: () => readonly RpcServerInfo[];

  #negotiated = false;
  #extendedSecurity = false;
  #nextUid = 1;
  #nextTid = 1;
  #nextFid = 1;
  #nextSid = 1;
  readonly #sessions = new Map<number, Smb1Session>();
  readonly #trees = new Map<number, Smb1Tree>();
  readonly #opens = new Map<number, Smb1Open>();
  readonly #searches = new Map<number, Smb1Search>();

  constructor(opts: {
    readonly backend: SmbServerBackend;
    readonly connId: string;
    readonly calledServerName?: string | null;
    readonly serversForBrowser?: () => readonly RpcServerInfo[];
  }) {
    this.#backend = opts.backend;
    this.#connId = opts.connId;
    this.#calledServerName = opts.calledServerName ?? null;
    this.#serverListProvider = opts.serversForBrowser;
  }

  /** Process one SMB1 message frame. */
  async handleMessage(packet: Uint8Array): Promise<Uint8Array | null> {
    const hdr = parseSmb1Header(packet);
    if (!hdr) return null;

    const unicode = (hdr.flags2 & SMB1_FLAGS2.UNICODE) !== 0;
    const ntStatus = (hdr.flags2 & SMB1_FLAGS2.NT_STATUS) !== 0;
    const replyFlags =
      SMB1_FLAGS.REPLY | SMB1_FLAGS.CASE_INSENSITIVE | SMB1_FLAGS.CANONICALIZED_PATHS;
    const replyFlags2 =
      SMB1_FLAGS2.LONG_NAMES |
      (unicode ? SMB1_FLAGS2.UNICODE : 0) |
      (ntStatus ? SMB1_FLAGS2.NT_STATUS : 0) |
      (this.#extendedSecurity ? SMB1_FLAGS2.EXTENDED_SECURITY : 0);

    const makeError = (status: number, uid = hdr.uid, tid = hdr.tid) => {
      const wireStatus = ntStatus ? status : ntStatusToDosError(status);
      const rHdr = encodeSmb1Header({
        command: hdr.command,
        status: wireStatus,
        flags: replyFlags,
        flags2: replyFlags2,
        pidHigh: hdr.pidHigh,
        tid,
        pidLow: hdr.pidLow,
        uid,
        mid: hdr.mid,
      });
      return buildSmb1Packet(rHdr, new Uint8Array(0), new Uint8Array(0));
    };

    try {
      const wc = u8(packet, SMB1_HEADER_SIZE);
      const wordsOff = SMB1_HEADER_SIZE + 1;
      const bcOff = wordsOff + wc * 2;
      if (bcOff + 2 > packet.length) {
        return makeError(NTSTATUS.INVALID_PARAMETER);
      }
      const words = packet.subarray(wordsOff, bcOff);
      const bc = new DataView(packet.buffer, packet.byteOffset + bcOff, 2).getUint16(0, true);
      const dataOff = bcOff + 2;
      const data = packet.subarray(dataOff, Math.min(packet.length, dataOff + bc));

      const res = await this.#dispatchCommand(hdr, words, data, dataOff, packet, {
        unicode,
        ntStatus,
      });

      const wireStatus = ntStatus ? res.status : ntStatusToDosError(res.status);
      const rHdr = encodeSmb1Header({
        command: hdr.command,
        status: wireStatus,
        flags: replyFlags,
        flags2: res.flags2 ?? replyFlags2,
        pidHigh: hdr.pidHigh,
        tid: res.tid ?? hdr.tid,
        pidLow: hdr.pidLow,
        uid: res.uid ?? hdr.uid,
        mid: hdr.mid,
      });
      return buildSmb1Packet(rHdr, res.words, res.data);
    } catch (err) {
      const status = err instanceof SmbStatusError ? err.status : NTSTATUS.UNSUCCESSFUL;
      return makeError(status);
    }
  }

  /** Closes what is open, all at once: a file on a disk that does not answer
   *  keeps no other open. */
  async #closeOpens(which: (open: Smb1Open) => boolean, abortWrites: boolean): Promise<void> {
    const its = Array.from(this.#opens).filter(([, open]) => which(open));
    for (const [fid] of its) this.#opens.delete(fid);
    await Promise.all(
      its.map(async ([, { hostHandleId }]) => {
        if (hostHandleId === null) return;
        await this.#backend.closeHandle(hostHandleId, abortWrites).catch(() => {});
      }),
    );
  }

  /** Clean up handles/searches/sessions when connection closes. */
  async close(abortWrites = true): Promise<void> {
    const searches = [...this.#searches.values()];
    this.#searches.clear();
    await Promise.all([
      ...searches.map(async ({ hostHandleId }) => {
        await this.#backend.closeHandle(hostHandleId, false).catch(() => {});
      }),
      this.#closeOpens(() => true, abortWrites),
    ]);
    this.#trees.clear();
    for (const sess of this.#sessions.values()) {
      await this.#backend.closeSession(sess.key, abortWrites).catch(() => {});
    }
    this.#sessions.clear();
  }

  async #dispatchCommand(
    hdr: Smb1Header,
    words: Uint8Array,
    data: Uint8Array,
    dataOff: number,
    packet: Uint8Array,
    opts: { readonly unicode: boolean; readonly ntStatus: boolean },
  ): Promise<{
    readonly status: number;
    readonly words: Uint8Array;
    readonly data: Uint8Array;
    readonly uid?: number;
    readonly tid?: number;
    readonly flags2?: number;
  }> {
    switch (hdr.command) {
      case SMB1_CMD.NEGOTIATE:
        return this.#handleNegotiate(hdr, packet);

      case SMB1_CMD.SESSION_SETUP_ANDX:
        return this.#handleSessionSetup(hdr, words, data, opts.unicode);

      case SMB1_CMD.LOGOFF_ANDX: {
        const sess = this.#sessions.get(hdr.uid);
        if (sess) {
          this.#sessions.delete(hdr.uid);
          await this.#backend.closeSession(sess.key, false);
        }
        return {
          status: NTSTATUS.SUCCESS,
          words: Uint8Array.from([SMB1_CMD.NO_ANDX_COMMAND, 0, 0, 0]),
          data: new Uint8Array(0),
        };
      }

      case SMB1_CMD.TREE_CONNECT_ANDX:
        return await this.#handleTreeConnect(hdr, words, data, dataOff, opts.unicode);

      case SMB1_CMD.TREE_DISCONNECT: {
        const tree = this.#trees.get(hdr.tid);
        if (tree) {
          await this.#closeOpens(({ tid }) => tid === tree.tid, false);
          this.#trees.delete(tree.tid);
        }
        return { status: NTSTATUS.SUCCESS, words: new Uint8Array(0), data: new Uint8Array(0) };
      }

      case SMB1_CMD.NT_CREATE_ANDX:
        return await this.#handleNtCreate(hdr, words, data, dataOff, opts.unicode);

      case SMB1_CMD.OPEN_ANDX:
        return await this.#handleOpenAndX(hdr, words, data, dataOff, opts.unicode);

      case SMB1_CMD.READ_ANDX:
        return await this.#handleReadAndX(hdr, words);

      case SMB1_CMD.READ:
        return await this.#handleRead(words);

      case SMB1_CMD.WRITE_ANDX:
        return await this.#handleWriteAndX(hdr, words, packet);

      case SMB1_CMD.WRITE:
        return await this.#handleWrite(words, data);

      case SMB1_CMD.CLOSE: {
        if (words.length < 2) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short close");
        const fid = new DataView(words.buffer, words.byteOffset).getUint16(0, true);
        const open = this.#opens.get(fid);
        if (open) {
          this.#opens.delete(fid);
          if (!open.isPipe && open.hostHandleId !== null) {
            await this.#backend.closeHandle(open.hostHandleId, false);
          }
        }
        return { status: NTSTATUS.SUCCESS, words: new Uint8Array(0), data: new Uint8Array(0) };
      }

      case SMB1_CMD.FIND_CLOSE2: {
        if (words.length >= 2) {
          const sid = new DataView(words.buffer, words.byteOffset).getUint16(0, true);
          const s = this.#searches.get(sid);
          if (s) {
            this.#searches.delete(sid);
            await this.#backend.closeHandle(s.hostHandleId, false).catch(() => {});
          }
        }
        return { status: NTSTATUS.SUCCESS, words: new Uint8Array(0), data: new Uint8Array(0) };
      }

      case SMB1_CMD.TRANSACTION:
        return await this.#handleTransaction(hdr, words, data, dataOff, packet, opts.unicode);

      case SMB1_CMD.TRANSACTION2:
        return await this.#handleTransaction2(hdr, words, packet, opts.unicode);

      case SMB1_CMD.QUERY_INFORMATION:
        return await this.#handleQueryInformation(hdr, data, dataOff, opts.unicode);

      case SMB1_CMD.SET_INFORMATION:
      case SMB1_CMD.SET_INFORMATION2:
        // [MS-CIFS] §2.2.4.10 & §2.2.4.30: legacy attribute/mtime updates (best-effort no-op).
        return { status: NTSTATUS.SUCCESS, words: new Uint8Array(0), data: new Uint8Array(0) };

      case SMB1_CMD.QUERY_INFORMATION2:
        return await this.#handleQueryInformation2(hdr, words);

      case SMB1_CMD.QUERY_INFORMATION_DISK:
        return await this.#handleQueryInformationDisk(hdr);

      case SMB1_CMD.CHECK_DIRECTORY: {
        const tree = this.#requireDiskTree(hdr.tid);
        const pathStr = readSmbString(data, 1, opts.unicode, dataOff).text;
        const opened = await this.#backend.open({
          ownerSession: this.#sessionKey(hdr.uid),
          serverName: tree.serverName,
          shareName: tree.shareName,
          relativePath: pathStr,
          desiredAccess: ACCESS_MASK.FILE_READ_ATTRIBUTES,
          createDisposition: CREATE_DISP.OPEN,
          createOptions: CREATE_OPT.DIRECTORY_FILE,
        });
        await this.#backend.closeHandle(opened.handleId, false);
        return { status: NTSTATUS.SUCCESS, words: new Uint8Array(0), data: new Uint8Array(0) };
      }

      case SMB1_CMD.DELETE: {
        const tree = this.#requireDiskTree(hdr.tid);
        const pathStr = readSmbString(data, 1, opts.unicode, dataOff).text;
        const opened = await this.#backend.open({
          ownerSession: this.#sessionKey(hdr.uid),
          serverName: tree.serverName,
          shareName: tree.shareName,
          relativePath: pathStr,
          desiredAccess: ACCESS_MASK.DELETE,
          createDisposition: CREATE_DISP.OPEN,
          createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
        });
        try {
          await this.#backend.setDeleteOnClose(opened.handleId, true);
        } finally {
          await this.#backend.closeHandle(opened.handleId, false);
        }
        return { status: NTSTATUS.SUCCESS, words: new Uint8Array(0), data: new Uint8Array(0) };
      }

      case SMB1_CMD.RENAME: {
        const tree = this.#requireDiskTree(hdr.tid);
        const oldName = readSmbString(data, 1, opts.unicode, dataOff);
        const newName = readSmbString(data, oldName.nextOffset + 1, opts.unicode, dataOff);
        const opened = await this.#backend.open({
          ownerSession: this.#sessionKey(hdr.uid),
          serverName: tree.serverName,
          shareName: tree.shareName,
          relativePath: oldName.text,
          desiredAccess: ACCESS_MASK.DELETE,
          createDisposition: CREATE_DISP.OPEN,
          createOptions: 0,
        });
        try {
          await this.#backend.rename(opened.handleId, newName.text, false);
        } finally {
          await this.#backend.closeHandle(opened.handleId, false);
        }
        return { status: NTSTATUS.SUCCESS, words: new Uint8Array(0), data: new Uint8Array(0) };
      }

      case SMB1_CMD.CREATE_DIRECTORY:
      case SMB1_CMD.DELETE_DIRECTORY: {
        // (Whether a guest may is the share's to say: a drop box refuses both.)
        const makes = hdr.command === SMB1_CMD.CREATE_DIRECTORY;
        const tree = this.#requireDiskTree(hdr.tid);
        const opened = await this.#backend.open({
          ownerSession: this.#sessionKey(hdr.uid),
          serverName: tree.serverName,
          shareName: tree.shareName,
          relativePath: readSmbString(data, 1, opts.unicode, dataOff).text,
          desiredAccess: makes ? ACCESS_MASK.FILE_READ_ATTRIBUTES : ACCESS_MASK.DELETE,
          createDisposition: makes ? CREATE_DISP.CREATE : CREATE_DISP.OPEN,
          createOptions: CREATE_OPT.DIRECTORY_FILE,
        });
        try {
          if (!makes) await this.#backend.setDeleteOnClose(opened.handleId, true);
        } finally {
          await this.#backend.closeHandle(opened.handleId, false);
        }
        return { status: NTSTATUS.SUCCESS, words: new Uint8Array(0), data: new Uint8Array(0) };
      }

      case SMB1_CMD.FLUSH: {
        if (words.length < 2) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short flush");
        const fid = new DataView(words.buffer, words.byteOffset).getUint16(0, true);
        // [MS-CIFS] 2.2.4.6: FID 0xFFFF is every file the client has open.
        const opens = fid === 0xffff ? [...this.#opens.values()] : [this.#opens.get(fid)];
        for (const open of opens) {
          if (!open) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "bad fid");
          if (open.hostHandleId !== null) await this.#backend.flush(open.hostHandleId);
        }
        return { status: NTSTATUS.SUCCESS, words: new Uint8Array(0), data: new Uint8Array(0) };
      }

      case SMB1_CMD.LOCKING_ANDX:
        await this.#lock(words, data);
        return {
          status: NTSTATUS.SUCCESS,
          words: Uint8Array.from([SMB1_CMD.NO_ANDX_COMMAND, 0, 0, 0]),
          data: new Uint8Array(0),
        };

      case SMB1_CMD.ECHO:
        return { status: NTSTATUS.SUCCESS, words: Uint8Array.from([1, 0]), data };

      default:
        throw new SmbStatusError(
          NTSTATUS.NOT_IMPLEMENTED,
          `unsupported SMB1 cmd 0x${hdr.command.toString(16)}`,
        );
    }
  }

  /** [MS-CIFS] §2.2.4.32 SMB_COM_LOCKING_ANDX: first what is let go of, then
   *  what is locked. Nobody waits for a lock here. */
  async #lock(words: Uint8Array, data: Uint8Array): Promise<void> {
    if (!this.#backend.lock || words.length < 16) return;
    const head = new DataView(words.buffer, words.byteOffset, words.byteLength);
    const open = this.#opens.get(head.getUint16(4, true));
    if (!open || open.hostHandleId === null) return;
    const type = u8(words, 6);
    const isLarge = (type & 0x10) !== 0;
    const size = isLarge ? 20 : 10;
    const unlocks = head.getUint16(12, true);
    const count = unlocks + head.getUint16(14, true);
    if (count * size > data.length)
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short locking_andx");
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const number = (at: number) =>
      isLarge
        ? dv.getUint32(at, true) * 2 ** 32 + dv.getUint32(at + 4, true)
        : dv.getUint32(at, true);
    const parts = Array.from({ length: count }, (_, i): SmbLock => {
      const at = i * size + (isLarge ? 4 : 2);
      return {
        from: number(at),
        length: number(at + (isLarge ? 8 : 4)),
        kind: i < unlocks ? "unlock" : type & 1 ? "shared" : "exclusive",
      };
    });
    if (parts.length) await this.#backend.lock(open.hostHandleId, parts);
  }

  #sessionKey(uid: number): string {
    return this.#sessions.get(uid)?.key ?? `${this.#connId}:u${String(uid)}`;
  }

  #requireDiskTree(tid: number): Smb1Tree {
    const t = this.#trees.get(tid);
    if (!t || t.isIpc) throw new SmbStatusError(NTSTATUS.BAD_NETWORK_NAME, "no disk tree");
    return t;
  }

  /**
   * [MS-CIFS] §2.2.4.52.2 & [MS-SMB] §2.2.4.5.2.1 SMB_COM_NEGOTIATE Response:
   * Selects "NT LM 0.12" when offered; supports both Extended Security (Win2000/XP)
   * and classic Challenge-Response / Guest (Win95/98/ME/NT4).
   */
  #handleNegotiate(hdr: Smb1Header, packet: Uint8Array) {
    if (this.#negotiated) {
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "duplicate SMB_COM_NEGOTIATE");
    }
    const dialects = parseSmb1NegotiateDialects(packet) ?? [];
    let chosenIdx = dialects.indexOf("NT LM 0.12");
    if (chosenIdx < 0) chosenIdx = dialects.indexOf("LM1.2X002");
    if (chosenIdx < 0) chosenIdx = dialects.indexOf("LANMAN1.0");
    if (chosenIdx < 0) {
      return {
        status: NTSTATUS.SUCCESS,
        words: Uint8Array.from([0xff, 0xff]),
        data: new Uint8Array(0),
      };
    }
    this.#negotiated = true;

    const clientExtSec = (hdr.flags2 & SMB1_FLAGS2.EXTENDED_SECURITY) !== 0;
    this.#extendedSecurity = clientExtSec;

    // WordCount = 17 (34 bytes) for NT LM 0.12
    const words = new Uint8Array(34);
    const dv = new DataView(words.buffer);
    dv.setUint16(0, chosenIdx, true); // DialectIndex
    words[2] = 0x03; // SecurityMode: User-level (0x01) | Challenge/Response encrypted passwords (0x02)
    dv.setUint16(3, 50, true); // MaxMpxCount
    dv.setUint16(5, 1, true); // MaxNumberVcs
    dv.setUint32(7, 16644, true); // MaxBufferSize
    dv.setUint32(11, 65536, true); // MaxRawSize
    dv.setUint32(15, 0, true); // SessionKey
    const caps =
      SMB1_CAP.UNICODE |
      SMB1_CAP.LARGE_FILES |
      SMB1_CAP.NT_SMBS |
      SMB1_CAP.RPC_REMOTE_APIS |
      SMB1_CAP.STATUS32 |
      SMB1_CAP.NT_FIND |
      SMB1_CAP.INFOLEVEL_PASSTHRU |
      SMB1_CAP.LARGE_READX |
      SMB1_CAP.LARGE_WRITEX |
      (clientExtSec ? SMB1_CAP.EXTENDED_SECURITY : 0);
    dv.setUint32(19, caps >>> 0, true); // Capabilities
    dv.setBigUint64(23, unixMsToFiletime(Date.now()), true); // SystemTime
    dv.setInt16(31, 0, true); // ServerTimeZone (UTC)

    let data: Uint8Array;
    if (clientExtSec) {
      words[33] = 0; // ChallengeLength MUST be 0 for Extended Security ([MS-SMB] §2.2.4.5.2.1)
      data = concatBytes(this.#backend.serverGuid.subarray(0, 16), encodeSpnegoServerInit());
    } else {
      const challenge = new Uint8Array(8);
      crypto.getRandomValues(challenge);
      words[33] = 8; // ChallengeLength = 8
      const dom = encodeSmbString(
        this.#backend.workgroup,
        (hdr.flags2 & SMB1_FLAGS2.UNICODE) !== 0,
      );
      const srv = encodeSmbString(
        this.#calledServerName ?? this.#backend.serverName,
        (hdr.flags2 & SMB1_FLAGS2.UNICODE) !== 0,
      );
      data = concatBytes(challenge, dom, srv);
    }

    return { status: NTSTATUS.SUCCESS, words, data };
  }

  /**
   * [MS-CIFS] §2.2.4.53 & [MS-SMB] §2.2.4.6 SMB_COM_SESSION_SETUP_ANDX:
   * Handles both WordCount=12 (Extended Security SPNEGO/NTLMSSP) and WordCount=13
   * (non-extended Win95/98/ME/NT4), granting guest access (SMB_SETUP_GUEST = 0x0001).
   */
  #handleSessionSetup(hdr: Smb1Header, words: Uint8Array, data: Uint8Array, unicode: boolean) {
    let sess = hdr.uid !== 0 ? this.#sessions.get(hdr.uid) : undefined;
    if (!sess) {
      const uid = this.#nextUid++;
      const ch = new Uint8Array(8);
      crypto.getRandomValues(ch);
      sess = {
        uid,
        key: `${this.#connId}:u${String(uid)}`,
        serverChallenge: ch,
        authenticated: false,
      };
      this.#sessions.set(uid, sess);
    }

    // Extended Security: WordCount = 12 (24 bytes), SecurityBlobLength at words offset 14
    if (words.length === 24 && this.#extendedSecurity) {
      const secLen = new DataView(words.buffer, words.byteOffset).getUint16(14, true);
      const secBlob = data.subarray(0, Math.min(secLen, data.length));
      const unwrapped = unwrapSpnegoOrRawNtlm(secBlob);
      const ntlm = unwrapped.ntlm ? parseNtlmMessage(unwrapped.ntlm) : null;

      if (ntlm && ntlm.type === 1) {
        const ch = buildNtlmChallenge({
          serverName: this.#calledServerName ?? this.#backend.serverName,
          domainName: this.#backend.workgroup,
          serverChallenge: sess.serverChallenge,
          clientFlags: ntlm.flags,
          timestamp: unixMsToFiletime(Date.now()),
        });
        const outBlob = unwrapped.wrappedInSpnego
          ? encodeSpnegoNegTokenResp({
              negState: SPNEGO_STATE.ACCEPT_INCOMPLETE,
              supportedMech: OID_NTLMSSP,
              responseToken: ch,
            })
          : ch;
        const rWords = new Uint8Array(8); // WordCount = 4
        const rdv = new DataView(rWords.buffer);
        rWords[0] = SMB1_CMD.NO_ANDX_COMMAND;
        rdv.setUint16(4, 0, true); // Action
        rdv.setUint16(6, outBlob.length, true); // SecurityBlobLength
        const odd = ((SMB1_HEADER_SIZE + 1 + rWords.length + 2 + outBlob.length) & 1) !== 0;
        const rData = concatBytes(
          outBlob,
          encodeSmbString("Yore", unicode, odd),
          encodeSmbString("Yore SMB", unicode, false),
        );
        return {
          status: NTSTATUS.MORE_PROCESSING_REQUIRED,
          words: rWords,
          data: rData,
          uid: sess.uid,
        };
      }

      sess.authenticated = true;
      const outBlob = unwrapped.wrappedInSpnego
        ? encodeSpnegoNegTokenResp({ negState: SPNEGO_STATE.ACCEPT_COMPLETED })
        : new Uint8Array(0);
      const rWords = new Uint8Array(8); // WordCount = 4
      const rdv = new DataView(rWords.buffer);
      rWords[0] = SMB1_CMD.NO_ANDX_COMMAND;
      rdv.setUint16(4, 0x0001, true); // SMB_SETUP_GUEST
      rdv.setUint16(6, outBlob.length, true);
      const odd = ((SMB1_HEADER_SIZE + 1 + rWords.length + 2 + outBlob.length) & 1) !== 0;
      const rData = concatBytes(
        outBlob,
        encodeSmbString("Yore", unicode, odd),
        encodeSmbString("Yore SMB", unicode, false),
      );
      return { status: NTSTATUS.SUCCESS, words: rWords, data: rData, uid: sess.uid };
    }

    // Classic non-extended Session Setup (Win95/98/ME/NT4): WordCount = 13 (or 10)
    sess.authenticated = true;
    const rWords = new Uint8Array(6); // WordCount = 3
    const rdv = new DataView(rWords.buffer);
    rWords[0] = SMB1_CMD.NO_ANDX_COMMAND;
    rdv.setUint16(4, 0x0001, true); // SMB_SETUP_GUEST
    const odd = ((SMB1_HEADER_SIZE + 1 + rWords.length + 2) & 1) !== 0;
    const rData = concatBytes(
      encodeSmbString("Yore", unicode, odd),
      encodeSmbString("Yore SMB", unicode, false),
      encodeSmbString(this.#backend.workgroup, unicode, false),
    );
    return { status: NTSTATUS.SUCCESS, words: rWords, data: rData, uid: sess.uid };
  }

  /** [MS-CIFS] §2.2.4.55 SMB_COM_TREE_CONNECT_ANDX. */
  async #handleTreeConnect(
    hdr: Smb1Header,
    words: Uint8Array,
    data: Uint8Array,
    dataOff: number,
    unicode: boolean,
  ) {
    if (words.length < 8)
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short tree_connect");
    const pwLen = new DataView(words.buffer, words.byteOffset).getUint16(6, true);
    const pathInfo = readSmbString(data, pwLen, unicode, dataOff);
    const parsed = parseUncSharePath(pathInfo.text);
    if (!parsed) throw new SmbStatusError(NTSTATUS.BAD_NETWORK_NAME, `bad UNC ${pathInfo.text}`);

    const targetServer = parsed.server || this.#calledServerName;
    const isIpc = parsed.share.toUpperCase() === "IPC$";
    let readOnly = true;
    let shareName = parsed.share;
    if (!isIpc) {
      const found = await this.#backend.findShare(targetServer, parsed.share);
      if (!found)
        throw new SmbStatusError(NTSTATUS.BAD_NETWORK_NAME, `unknown share ${parsed.share}`);
      readOnly = found.readOnly;
      shareName = found.name;
    }

    const tid = this.#nextTid++;
    this.#trees.set(tid, {
      tid,
      uid: hdr.uid,
      serverName: targetServer,
      shareName,
      isIpc,
      readOnly,
    });

    const rWords = new Uint8Array(6); // WordCount = 3
    rWords[0] = SMB1_CMD.NO_ANDX_COMMAND;
    new DataView(rWords.buffer).setUint16(4, 0x0001, true); // OptionalSupport: SMB_SUPPORT_SEARCH_BITS
    const service = encodeOem(isIpc ? "IPC\0" : "A:\0");
    const fsName = encodeSmbString(isIpc ? "" : "NTFS", unicode, false);
    return { status: NTSTATUS.SUCCESS, words: rWords, data: concatBytes(service, fsName), tid };
  }

  /** [MS-CIFS] §2.2.4.64 SMB_COM_NT_CREATE_ANDX. */
  async #handleNtCreate(
    hdr: Smb1Header,
    words: Uint8Array,
    data: Uint8Array,
    dataOff: number,
    unicode: boolean,
  ) {
    const tree = this.#trees.get(hdr.tid);
    if (!tree) throw new SmbStatusError(NTSTATUS.NETWORK_NAME_DELETED, "no tree");
    if (words.length < 48) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short nt_create");
    const dv = new DataView(words.buffer, words.byteOffset);
    const desiredAccess = dv.getUint32(15, true);
    const createDisposition = dv.getUint32(35, true);
    const createOptions = dv.getUint32(39, true);
    const nameStr = readSmbString(data, 0, unicode, dataOff).text;

    if (tree.isIpc) {
      const pipe = nameStr.replace(/^\\+/, "").toLowerCase();
      if (pipe !== "srvsvc" && pipe !== "wkssvc") {
        throw new SmbStatusError(NTSTATUS.OBJECT_NAME_NOT_FOUND, `unknown pipe ${pipe}`);
      }
      const fid = this.#nextFid++;
      this.#opens.set(fid, {
        fid,
        tid: tree.tid,
        uid: hdr.uid,
        relName: pipe,
        isPipe: true,
        pipeName: pipe,
        hostHandleId: null,
        desiredAccess,
        deletePending: false,
        pipeOutQueue: [],
      });
      return {
        status: NTSTATUS.SUCCESS,
        words: encodeNtCreateRespWords(
          fid,
          CREATE_ACTION.OPENED,
          {
            name: pipe,
            isDir: false,
            size: 0,
            allocationSize: 0,
            attributes: FILE_ATTR.NORMAL,
            createdMs: Date.now(),
            modifiedMs: Date.now(),
            indexNumber: BigInt(fid),
          },
          2 /* FileTypeMessageModePipe */,
        ),
        data: new Uint8Array(0),
      };
    }

    const opened = await this.#backend.open({
      ownerSession: this.#sessionKey(hdr.uid),
      serverName: tree.serverName,
      shareName: tree.shareName,
      relativePath: nameStr,
      desiredAccess,
      createDisposition,
      createOptions,
    });
    const fid = this.#nextFid++;
    this.#opens.set(fid, {
      fid,
      tid: tree.tid,
      uid: hdr.uid,
      relName: nameStr,
      isPipe: false,
      pipeName: "",
      hostHandleId: opened.handleId,
      desiredAccess,
      deletePending: (createOptions & CREATE_OPT.DELETE_ON_CLOSE) !== 0,
      pipeOutQueue: [],
    });
    return {
      status: NTSTATUS.SUCCESS,
      words: encodeNtCreateRespWords(fid, opened.createAction, opened.stat, 0),
      data: new Uint8Array(0),
    };
  }

  /** [MS-CIFS] §2.2.4.41 SMB_COM_OPEN_ANDX (used heavily by Windows 95/98/ME). */
  async #handleOpenAndX(
    hdr: Smb1Header,
    words: Uint8Array,
    data: Uint8Array,
    dataOff: number,
    unicode: boolean,
  ) {
    const tree = this.#requireDiskTree(hdr.tid);
    if (words.length < 30) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short open_andx");
    const dv = new DataView(words.buffer, words.byteOffset);
    const accessMode = dv.getUint16(6, true) & 0x03;
    const openFunction = dv.getUint16(16, true);
    const nameStr = readSmbString(data, 0, unicode, dataOff).text;

    const desiredAccess =
      accessMode === 0
        ? ACCESS_MASK.FILE_READ_DATA
        : accessMode === 1
          ? ACCESS_MASK.FILE_WRITE_DATA
          : ACCESS_MASK.FILE_READ_DATA | ACCESS_MASK.FILE_WRITE_DATA;
    const existAction = openFunction & 0x03;
    const createBit = (openFunction & 0x10) !== 0;
    let disp: number = CREATE_DISP.OPEN;
    if (createBit && existAction === 0) disp = CREATE_DISP.CREATE;
    else if (createBit && existAction === 1) disp = CREATE_DISP.OPEN_IF;
    else if (createBit && existAction === 2) disp = CREATE_DISP.OVERWRITE_IF;
    else if (!createBit && existAction === 2) disp = CREATE_DISP.OVERWRITE;

    const opened = await this.#backend.open({
      ownerSession: this.#sessionKey(hdr.uid),
      serverName: tree.serverName,
      shareName: tree.shareName,
      relativePath: nameStr,
      desiredAccess,
      createDisposition: disp,
      createOptions: CREATE_OPT.NON_DIRECTORY_FILE,
    });
    const fid = this.#nextFid++;
    this.#opens.set(fid, {
      fid,
      tid: tree.tid,
      uid: hdr.uid,
      relName: nameStr,
      isPipe: false,
      pipeName: "",
      hostHandleId: opened.handleId,
      desiredAccess,
      deletePending: false,
      pipeOutQueue: [],
    });

    const rWords = new Uint8Array(30); // WordCount = 15
    const rdv = new DataView(rWords.buffer);
    rWords[0] = SMB1_CMD.NO_ANDX_COMMAND;
    rdv.setUint16(4, fid, true);
    if (dv.getUint16(4, true) & 0x01) {
      // REQ_ATTRIB: a client that did not ask gets zeros.
      rdv.setUint16(6, opened.stat.attributes & 0xffff, true);
      rdv.setUint32(8, Math.floor(opened.stat.modifiedMs / 1000) >>> 0, true);
      rdv.setUint32(12, opened.stat.size >>> 0, true);
      rdv.setUint16(16, accessMode, true);
      rdv.setUint16(18, 0, true); // FileTypeDisk
    }
    rdv.setUint16(22, opened.createAction === CREATE_ACTION.CREATED ? 2 : 1, true);
    return { status: NTSTATUS.SUCCESS, words: rWords, data: new Uint8Array(0) };
  }

  /** [MS-CIFS] §2.2.4.42 SMB_COM_READ_ANDX. */
  async #handleReadAndX(_hdr: Smb1Header, words: Uint8Array) {
    if (words.length < 20) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short read_andx");
    const dv = new DataView(words.buffer, words.byteOffset);
    const fid = dv.getUint16(4, true);
    const offsetLow = dv.getUint32(6, true);
    // [MS-SMB] §2.2.4.2.1 MaxCountHigh, where [MS-CIFS] has a timeout: older
    // clients write one there, which is no length.
    const isLarge = dv.getUint16(14, true) === 1;
    const maxCount = Math.min((isLarge ? 0x10000 : 0) + dv.getUint16(10, true), MOST_READ);
    const offsetHigh = words.length >= 24 ? dv.getUint32(20, true) : 0;
    const offset = offsetHigh * 0x100000000 + offsetLow;

    const open = this.#opens.get(fid);
    if (!open) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "bad fid");

    let chunk: Uint8Array;
    if (open.isPipe) {
      const next = open.pipeOutQueue.shift();
      chunk = next ? next.subarray(0, maxCount) : new Uint8Array(0);
    } else if (open.hostHandleId !== null) {
      chunk = await this.#backend.read(open.hostHandleId, offset, maxCount);
    } else {
      chunk = new Uint8Array(0);
    }

    const rWords = new Uint8Array(24); // WordCount = 12
    const rdv = new DataView(rWords.buffer);
    rWords[0] = SMB1_CMD.NO_ANDX_COMMAND;
    rdv.setUint16(4, 0xffff, true); // Available
    rdv.setUint16(10, chunk.length & 0xffff, true); // DataLength
    const dataOffset = SMB1_HEADER_SIZE + 1 + rWords.length + 2;
    rdv.setUint16(12, dataOffset, true); // DataOffset
    rdv.setUint16(14, (chunk.length >>> 16) & 0xffff, true); // DataLengthHigh
    return { status: NTSTATUS.SUCCESS, words: rWords, data: chunk };
  }

  /** [MS-CIFS] §2.2.4.43 SMB_COM_WRITE_ANDX. */
  async #handleWriteAndX(_hdr: Smb1Header, words: Uint8Array, packet: Uint8Array) {
    if (words.length < 24) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short write_andx");
    const dv = new DataView(words.buffer, words.byteOffset);
    const fid = dv.getUint16(4, true);
    const offsetLow = dv.getUint32(6, true);
    // [MS-SMB] §2.2.4.3.1 DataLengthHigh, which [MS-CIFS] reserves: it counts
    // only in a message that can hold so much.
    const lengthHigh = packet.length > 0xffff ? dv.getUint16(18, true) : 0;
    const dataLength = lengthHigh * 0x10000 + dv.getUint16(20, true);
    const dataOffset = dv.getUint16(22, true);
    const offsetHigh = words.length >= 28 ? dv.getUint32(24, true) : 0;
    const offset = offsetHigh * 0x100000000 + offsetLow;

    const open = this.#opens.get(fid);
    if (!open) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "bad fid");
    if (dataOffset + dataLength > packet.length) {
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "write_andx out of bounds");
    }
    const payload = packet.subarray(dataOffset, dataOffset + dataLength);

    let written: number;
    if (open.isPipe) {
      const rpcResp = await this.#execSrvsvc(open.tid, payload);
      if (rpcResp) open.pipeOutQueue.push(rpcResp);
      written = payload.length;
    } else if (open.hostHandleId !== null) {
      written = await this.#backend.write(open.hostHandleId, offset, payload);
    } else {
      throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "no handle");
    }

    const rWords = new Uint8Array(12); // WordCount = 6
    const rdv = new DataView(rWords.buffer);
    rWords[0] = SMB1_CMD.NO_ANDX_COMMAND;
    rdv.setUint16(4, written & 0xffff, true);
    rdv.setUint16(6, 0xffff, true);
    rdv.setUint16(8, (written >>> 16) & 0xffff, true);
    return { status: NTSTATUS.SUCCESS, words: rWords, data: new Uint8Array(0) };
  }

  /**
   * [MS-CIFS] Section 2.2.4.11 SMB_COM_READ (0x0A):
   * "SMB_Parameters { UCHAR WordCount; Words { USHORT FID;
   *  USHORT CountOfBytesToRead; ULONG ReadOffsetInBytes;
   *  USHORT EstimateOfRemainingBytesToBeRead; } }"
   */
  async #handleRead(words: Uint8Array) {
    if (words.length < 10) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short read");
    const dv = new DataView(words.buffer, words.byteOffset);
    const fid = dv.getUint16(0, true);
    const count = dv.getUint16(2, true);
    const offset = dv.getUint32(4, true);

    const open = this.#opens.get(fid);
    if (!open || open.hostHandleId === null) {
      throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "bad fid");
    }
    const chunk = await this.#backend.read(open.hostHandleId, offset, count);
    const rWords = new Uint8Array(10); // WordCount = 5
    new DataView(rWords.buffer).setUint16(0, chunk.length & 0xffff, true);
    const rData = new Uint8Array(3 + chunk.length);
    rData[0] = 0x01; // BufferFormat: Data Block
    new DataView(rData.buffer).setUint16(1, chunk.length & 0xffff, true);
    rData.set(chunk, 3);
    return { status: NTSTATUS.SUCCESS, words: rWords, data: rData };
  }

  /**
   * [MS-CIFS] Section 2.2.4.12 SMB_COM_WRITE (0x0B):
   * "SMB_Parameters { UCHAR WordCount; Words { USHORT FID;
   *  USHORT CountOfBytesToWrite; ULONG WriteOffsetInBytes;
   *  USHORT EstimateOfRemainingBytesToBeWritten; } }
   *  SMB_Data { USHORT ByteCount; Bytes { UCHAR BufferFormat;
   *  USHORT DataLength; UCHAR Data[ CountOfBytesToWrite ]; } }"
   *
   * Per [MS-CIFS] §2.2.4.12.1: a CountOfBytesToWrite of 0 truncates the file
   * at WriteOffsetInBytes.
   */
  async #handleWrite(words: Uint8Array, data: Uint8Array) {
    if (words.length < 10) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short write");
    const dv = new DataView(words.buffer, words.byteOffset);
    const fid = dv.getUint16(0, true);
    const count = dv.getUint16(2, true);
    const offset = dv.getUint32(4, true);

    const open = this.#opens.get(fid);
    if (!open || open.hostHandleId === null) {
      throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "bad fid");
    }
    let written = 0;
    if (count === 0) {
      await this.#backend.setEndOfFile(open.hostHandleId, offset);
    } else {
      if (data.length < 3) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short write data");
      const dataLen = new DataView(data.buffer, data.byteOffset).getUint16(1, true);
      const len = Math.min(count, dataLen, data.length - 3);
      const payload = data.subarray(3, 3 + len);
      written = await this.#backend.write(open.hostHandleId, offset, payload);
    }
    const rWords = new Uint8Array(2); // WordCount = 1: CountOfBytesWritten
    new DataView(rWords.buffer).setUint16(0, written & 0xffff, true);
    return { status: NTSTATUS.SUCCESS, words: rWords, data: new Uint8Array(0) };
  }

  /**
   * [MS-CIFS] §2.2.4.33 SMB_COM_TRANSACTION:
   * Handles `\PIPE\LANMAN` (RAP `NetShareEnum` & `NetServerEnum2` for Win95/98/ME)
   * and `TRANS_TRANSACT_NMPIPE` (`0x0026`) for DCE/RPC `\PIPE\srvsvc` (NT4/2000/XP).
   */
  async #handleTransaction(
    hdr: Smb1Header,
    words: Uint8Array,
    data: Uint8Array,
    dataOff: number,
    packet: Uint8Array,
    unicode: boolean,
  ) {
    if (words.length < 28) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short trans");
    const dv = new DataView(words.buffer, words.byteOffset);
    const paramCount = dv.getUint16(18, true);
    const paramOff = dv.getUint16(20, true);
    const dataCount = dv.getUint16(22, true);
    const txDataOff = dv.getUint16(24, true);
    const setupCount = u8(words, 26);

    const txParams =
      paramCount > 0 && paramOff + paramCount <= packet.length
        ? packet.subarray(paramOff, paramOff + paramCount)
        : new Uint8Array(0);
    const txData =
      dataCount > 0 && txDataOff + dataCount <= packet.length
        ? packet.subarray(txDataOff, txDataOff + dataCount)
        : new Uint8Array(0);

    // Named-pipe transact (setup = [0x0026, FID])
    if (setupCount >= 2 && words.length >= 32) {
      const subCmd = dv.getUint16(28, true);
      const fid = dv.getUint16(30, true);
      if (subCmd === TRANS_NMPIPE_SUB.TRANSACT) {
        const open = this.#opens.get(fid);
        if (!open || !open.isPipe) {
          throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "bad pipe fid");
        }
        const out = (await this.#execSrvsvc(open.tid, txData)) ?? new Uint8Array(0);
        return buildTransReply(new Uint8Array(0), out);
      }
      if (subCmd === TRANS_NMPIPE_SUB.SET_STATE) {
        return buildTransReply(new Uint8Array(0), new Uint8Array(0));
      }
    }

    // \PIPE\LANMAN RAP request (Win95/98/ME share & browse list enumeration)
    const pipeName = readSmbString(data, 0, unicode, dataOff).text.toUpperCase();
    if (pipeName === "\\PIPE\\LANMAN") {
      const tree = this.#trees.get(hdr.tid);
      const srvName = tree?.serverName ?? this.#calledServerName ?? this.#backend.serverName;
      const shares = await this.#backend.listShares(srvName);
      const servers: readonly RpcServerInfo[] = this.#serverListProvider?.() ?? [
        {
          name: this.#backend.serverName,
          majorVersion: 5,
          minorVersion: 1,
          serverType: 0x00001003,
          comment: this.#backend.comment,
        },
      ];
      const rap = handleRapRequest(txParams, { shares, servers });
      if (!rap) throw new SmbStatusError(NTSTATUS.NOT_SUPPORTED, "unsupported RAP op");
      return buildTransReply(rap.params, rap.data);
    }

    throw new SmbStatusError(NTSTATUS.NOT_SUPPORTED, `unsupported transaction ${pipeName}`);
  }

  async #execSrvsvc(tid: number, pdu: Uint8Array): Promise<Uint8Array | null> {
    const tree = this.#trees.get(tid);
    const defaultServer = tree?.serverName ?? this.#calledServerName ?? this.#backend.serverName;
    const defaultShares = await this.#backend.listShares(defaultServer);
    const cache = new Map<string, readonly RpcShareInfo[]>();
    cache.set(defaultServer.toUpperCase(), defaultShares);
    if (defaultServer.toUpperCase() !== this.#backend.serverName.toUpperCase()) {
      cache.set(
        this.#backend.serverName.toUpperCase(),
        await this.#backend.listShares(this.#backend.serverName),
      );
    }
    return handleSrvsvcPdu(pdu, {
      defaultServerName: defaultServer,
      sharesForServer: (unc) => {
        const clean = (unc ?? defaultServer).replace(/^\\+/, "").toUpperCase();
        return cache.get(clean) ?? defaultShares;
      },
      serverInfoFor: (unc) => ({
        name: (unc ?? defaultServer).replace(/^\\+/, "") || this.#backend.serverName,
        majorVersion: 5,
        minorVersion: 1,
        serverType: 0x00001003,
        comment: this.#backend.comment,
      }),
    });
  }

  /** [MS-CIFS] §2.2.4.46 SMB_COM_TRANSACTION2 dispatcher. */
  async #handleTransaction2(
    hdr: Smb1Header,
    words: Uint8Array,
    packet: Uint8Array,
    unicode: boolean,
  ) {
    if (words.length < 30) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short trans2");
    const dv = new DataView(words.buffer, words.byteOffset);
    const maxDataCount = dv.getUint16(6, true);
    const paramCount = dv.getUint16(18, true);
    const paramOff = dv.getUint16(20, true);
    const dataCount = dv.getUint16(22, true);
    const txDataOff = dv.getUint16(24, true);
    const subCmd = dv.getUint16(28, true);

    const txParams =
      paramCount > 0 && paramOff + paramCount <= packet.length
        ? packet.subarray(paramOff, paramOff + paramCount)
        : new Uint8Array(0);
    const txData =
      dataCount > 0 && txDataOff + dataCount <= packet.length
        ? packet.subarray(txDataOff, txDataOff + dataCount)
        : new Uint8Array(0);

    switch (subCmd) {
      case TRANS2_SUB.FIND_FIRST2:
        return await this.#handleFindFirst2(hdr, txParams, paramOff, maxDataCount, unicode);
      case TRANS2_SUB.FIND_NEXT2:
        return this.#handleFindNext2(txParams, maxDataCount, unicode);
      case TRANS2_SUB.QUERY_FS_INFO:
        return await this.#handleTrans2QueryFsInfo(hdr, txParams, unicode);
      case TRANS2_SUB.QUERY_PATH_INFO:
        return await this.#handleTrans2QueryPathInfo(hdr, txParams, paramOff, unicode);
      case TRANS2_SUB.QUERY_FILE_INFO:
        return await this.#handleTrans2QueryFileInfo(txParams);
      case TRANS2_SUB.SET_FILE_INFO:
        return await this.#handleTrans2SetFileInfo(txParams, txData);
      case TRANS2_SUB.SET_PATH_INFO:
        return await this.#handleTrans2SetPathInfo(hdr, txParams, paramOff, txData, unicode);
      default:
        throw new SmbStatusError(
          NTSTATUS.NOT_SUPPORTED,
          `unsupported trans2 0x${subCmd.toString(16)}`,
        );
    }
  }

  /** [MS-CIFS] §2.2.6.2 TRANS2_FIND_FIRST2. */
  async #handleFindFirst2(
    hdr: Smb1Header,
    params: Uint8Array,
    paramOff: number,
    maxData: number,
    unicode: boolean,
  ) {
    const tree = this.#requireDiskTree(hdr.tid);
    if (params.length < 12)
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short find_first2");
    const dv = new DataView(params.buffer, params.byteOffset);
    const searchCount = dv.getUint16(2, true);
    const flags = dv.getUint16(4, true);
    const infoLevel = dv.getUint16(6, true);
    const rawPattern = readSmbString(params, 12, unicode, paramOff).text;

    // Split "\\dir\\pattern" into directory path + leaf pattern
    const cleaned = rawPattern.replace(/^\\+/, "");
    const lastSlash = cleaned.lastIndexOf("\\");
    const dirRel = lastSlash >= 0 ? cleaned.slice(0, lastSlash) : "";
    const leafPat = lastSlash >= 0 ? cleaned.slice(lastSlash + 1) : cleaned || "*";

    const opened = await this.#backend.open({
      ownerSession: this.#sessionKey(hdr.uid),
      serverName: tree.serverName,
      shareName: tree.shareName,
      relativePath: dirRel,
      desiredAccess: ACCESS_MASK.FILE_READ_DATA,
      createDisposition: CREATE_DISP.OPEN,
      createOptions: CREATE_OPT.DIRECTORY_FILE,
    });
    const allEntries: SmbFileStat[] = [];
    for (let restart = true; ; restart = false) {
      const some = await this.#backend.queryDirectory(opened.handleId, leafPat, {
        restart,
        maxEntries: 4096,
      });
      if (!some.length) break;
      allEntries.push(...some);
    }

    if (allEntries.length === 0) {
      await this.#backend.closeHandle(opened.handleId, false);
      throw new SmbStatusError(NTSTATUS.NO_SUCH_FILE, "no matches");
    }

    const encoded = encodeSmb1FindEntries(
      infoLevel,
      allEntries,
      0,
      Math.min(searchCount || 256, allEntries.length),
      Math.min(maxData || 16384, 32768),
      unicode,
    );
    const eos = encoded.count >= allEntries.length;
    const closeAfter = (flags & 0x0001) !== 0 || (eos && (flags & 0x0002) !== 0);

    let sid = 0;
    if (closeAfter) {
      await this.#backend.closeHandle(opened.handleId, false);
    } else {
      sid = this.#nextSid++;
      this.#searches.set(sid, {
        sid,
        tid: tree.tid,
        hostHandleId: opened.handleId,
        pattern: leafPat,
        entries: allEntries,
        cursor: encoded.count,
      });
    }

    const rParams = new Uint8Array(10);
    const rdv = new DataView(rParams.buffer);
    rdv.setUint16(0, sid, true); // SID
    rdv.setUint16(2, encoded.count, true); // SearchCount
    rdv.setUint16(4, eos ? 1 : 0, true); // EndOfSearch
    rdv.setUint16(6, 0, true); // EaErrorOffset
    rdv.setUint16(8, encoded.lastNameOffset, true); // LastNameOffset
    return buildTransReply(rParams, encoded.buffer);
  }

  /** [MS-CIFS] §2.2.6.3 TRANS2_FIND_NEXT2. */
  #handleFindNext2(params: Uint8Array, maxData: number, unicode: boolean) {
    if (params.length < 12)
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short find_next2");
    const dv = new DataView(params.buffer, params.byteOffset);
    const sid = dv.getUint16(0, true);
    const searchCount = dv.getUint16(2, true);
    const infoLevel = dv.getUint16(4, true);
    const flags = dv.getUint16(10, true);

    const search = this.#searches.get(sid);
    if (!search) throw new SmbStatusError(NTSTATUS.NO_MORE_FILES, "search closed");
    if (search.cursor >= search.entries.length) {
      this.#searches.delete(sid);
      void this.#backend.closeHandle(search.hostHandleId, false).catch(() => {});
      const rParams = new Uint8Array(8);
      new DataView(rParams.buffer).setUint16(2, 1, true); // EndOfSearch = 1
      return buildTransReply(rParams, new Uint8Array(0));
    }

    const encoded = encodeSmb1FindEntries(
      infoLevel,
      search.entries,
      search.cursor,
      searchCount || 256,
      Math.min(maxData || 16384, 32768),
      unicode,
    );
    search.cursor += encoded.count;
    const eos = search.cursor >= search.entries.length;
    if ((flags & 0x0001) !== 0 || (eos && (flags & 0x0002) !== 0)) {
      this.#searches.delete(sid);
      void this.#backend.closeHandle(search.hostHandleId, false).catch(() => {});
    }

    const rParams = new Uint8Array(8);
    const rdv = new DataView(rParams.buffer);
    rdv.setUint16(0, encoded.count, true);
    rdv.setUint16(2, eos ? 1 : 0, true);
    rdv.setUint16(4, 0, true);
    rdv.setUint16(6, encoded.lastNameOffset, true);
    return buildTransReply(rParams, encoded.buffer);
  }

  /** [MS-CIFS] §2.2.6.4 TRANS2_QUERY_FS_INFORMATION. */
  async #handleTrans2QueryFsInfo(hdr: Smb1Header, params: Uint8Array, unicode: boolean) {
    const tree = this.#requireDiskTree(hdr.tid);
    if (params.length < 2) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short query_fs");
    const level = new DataView(params.buffer, params.byteOffset).getUint16(0, true);

    switch (level) {
      case SMB1_FS_INFO.ALLOCATION: {
        const sp = await this.#backend.fsSpace(tree.serverName, tree.shareName);
        const unitBytes = 4096;
        const out = new Uint8Array(18);
        const dv = new DataView(out.buffer);
        dv.setUint32(0, 0, true); // idFileSystem
        dv.setUint32(4, 8, true); // cSectorUnit
        dv.setUint32(8, Math.floor(sp.totalBytes / unitBytes) >>> 0, true);
        dv.setUint32(12, Math.floor(sp.freeBytes / unitBytes) >>> 0, true);
        dv.setUint16(16, 512, true); // cbSector
        return buildTransReply(new Uint8Array(0), out);
      }
      case SMB1_FS_INFO.VOLUME: {
        const label = unicode
          ? encodeUtf16Le(tree.shareName.slice(0, 11))
          : encodeOem(tree.shareName.slice(0, 11));
        const out = new Uint8Array(5 + label.length);
        const dv = new DataView(out.buffer);
        dv.setUint32(0, 0x594f5245, true);
        out[4] = label.length;
        out.set(label, 5);
        return buildTransReply(new Uint8Array(0), out);
      }
      case SMB1_FS_INFO.QUERY_VOLUME_INFO:
      case SMB1_FS_INFO.PASSTHRU_VOLUME:
        return buildTransReply(new Uint8Array(0), encodeFsVolumeInfo(tree.shareName, 0x594f5245));
      case SMB1_FS_INFO.QUERY_SIZE_INFO:
      case SMB1_FS_INFO.PASSTHRU_SIZE: {
        const sp = await this.#backend.fsSpace(tree.serverName, tree.shareName);
        return buildTransReply(new Uint8Array(0), encodeFsSizeInfo(sp.totalBytes, sp.freeBytes));
      }
      case SMB1_FS_INFO.PASSTHRU_FULL_SIZE: {
        const sp = await this.#backend.fsSpace(tree.serverName, tree.shareName);
        return buildTransReply(
          new Uint8Array(0),
          encodeFsFullSizeInfo(sp.totalBytes, sp.freeBytes),
        );
      }
      case SMB1_FS_INFO.QUERY_DEVICE_INFO:
      case SMB1_FS_INFO.PASSTHRU_DEVICE:
        return buildTransReply(new Uint8Array(0), encodeFsDeviceInfo(tree.readOnly));
      case SMB1_FS_INFO.QUERY_ATTRIBUTE_INFO:
      case SMB1_FS_INFO.PASSTHRU_ATTRIBUTE:
        return buildTransReply(new Uint8Array(0), encodeFsAttributeInfo(tree.readOnly));
      default:
        throw new SmbStatusError(
          NTSTATUS.INVALID_INFO_CLASS,
          `unsupported fs level 0x${level.toString(16)}`,
        );
    }
  }

  /** [MS-CIFS] §2.2.6.6 TRANS2_QUERY_PATH_INFORMATION. */
  async #handleTrans2QueryPathInfo(
    hdr: Smb1Header,
    params: Uint8Array,
    paramOff: number,
    unicode: boolean,
  ) {
    const tree = this.#requireDiskTree(hdr.tid);
    if (params.length < 6) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short query_path");
    const level = new DataView(params.buffer, params.byteOffset).getUint16(0, true);
    const relPath = readSmbString(params, 6, unicode, paramOff).text;

    const opened = await this.#backend.open({
      ownerSession: this.#sessionKey(hdr.uid),
      serverName: tree.serverName,
      shareName: tree.shareName,
      relativePath: relPath,
      desiredAccess: ACCESS_MASK.FILE_READ_ATTRIBUTES,
      createDisposition: CREATE_DISP.OPEN,
      createOptions: 0,
    });
    await this.#backend.closeHandle(opened.handleId, false);
    const data = encodeSmb1FileInfo(level, opened.stat, relPath, false);
    return buildTransReply(new Uint8Array(2), data);
  }

  /** [MS-CIFS] §2.2.6.8 TRANS2_QUERY_FILE_INFORMATION. */
  async #handleTrans2QueryFileInfo(params: Uint8Array) {
    if (params.length < 4) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short query_file");
    const dv = new DataView(params.buffer, params.byteOffset);
    const fid = dv.getUint16(0, true);
    const level = dv.getUint16(2, true);
    const open = this.#opens.get(fid);
    if (!open || open.hostHandleId === null) {
      throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "bad fid");
    }
    const stat = await this.#backend.statHandle(open.hostHandleId);
    const data = encodeSmb1FileInfo(level, stat, open.relName, open.deletePending);
    return buildTransReply(new Uint8Array(2), data);
  }

  /** [MS-CIFS] §2.2.6.9 TRANS2_SET_FILE_INFORMATION. */
  async #handleTrans2SetFileInfo(params: Uint8Array, data: Uint8Array) {
    if (params.length < 4) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short set_file");
    const dv = new DataView(params.buffer, params.byteOffset);
    const fid = dv.getUint16(0, true);
    const level = dv.getUint16(2, true);
    const open = this.#opens.get(fid);
    if (!open || open.hostHandleId === null) {
      throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "bad fid");
    }
    await this.#applySetFileInfo(open, level, data);
    return buildTransReply(new Uint8Array(2), new Uint8Array(0));
  }

  /** [MS-CIFS] §2.2.6.7 TRANS2_SET_PATH_INFORMATION. */
  async #handleTrans2SetPathInfo(
    hdr: Smb1Header,
    params: Uint8Array,
    paramOff: number,
    data: Uint8Array,
    unicode: boolean,
  ) {
    const tree = this.#requireDiskTree(hdr.tid);
    if (params.length < 6) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short set_path");
    const level = new DataView(params.buffer, params.byteOffset).getUint16(0, true);
    const relPath = readSmbString(params, 6, unicode, paramOff).text;

    const opened = await this.#backend.open({
      ownerSession: this.#sessionKey(hdr.uid),
      serverName: tree.serverName,
      shareName: tree.shareName,
      relativePath: relPath,
      desiredAccess: ACCESS_MASK.FILE_WRITE_ATTRIBUTES | ACCESS_MASK.DELETE,
      createDisposition: CREATE_DISP.OPEN,
      createOptions: 0,
    });
    const tempOpen: Smb1Open = {
      fid: 0,
      tid: tree.tid,
      uid: hdr.uid,
      relName: relPath,
      isPipe: false,
      pipeName: "",
      hostHandleId: opened.handleId,
      desiredAccess: ACCESS_MASK.FILE_WRITE_ATTRIBUTES,
      deletePending: false,
      pipeOutQueue: [],
    };
    try {
      await this.#applySetFileInfo(tempOpen, level, data);
    } finally {
      await this.#backend.closeHandle(opened.handleId, false);
    }
    return buildTransReply(new Uint8Array(2), new Uint8Array(0));
  }

  async #applySetFileInfo(open: Smb1Open, level: number, data: Uint8Array): Promise<void> {
    if (open.hostHandleId === null) throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "no handle");
    switch (level) {
      case SMB1_FILE_INFO.SET_BASIC_INFO:
      case SMB1_FILE_INFO.PASSTHRU_BASIC: {
        if (data.length >= 24) {
          const lastWrite = new DataView(data.buffer, data.byteOffset).getBigInt64(16, true);
          const ms = lastWrite > 0n ? filetimeToUnixMs(lastWrite) : null;
          if (ms !== null) await this.#backend.setMtime(open.hostHandleId, ms);
        }
        return;
      }
      case SMB1_FILE_INFO.SET_DISPOSITION_INFO:
      case SMB1_FILE_INFO.PASSTHRU_DISPOSITION: {
        if (data.length >= 1) {
          const del = u8(data, 0) !== 0;
          await this.#backend.setDeleteOnClose(open.hostHandleId, del);
          open.deletePending = del;
        }
        return;
      }
      case SMB1_FILE_INFO.SET_EOF_INFO:
      case SMB1_FILE_INFO.PASSTHRU_EOF: {
        if (data.length >= 8) {
          const sz = Number(new DataView(data.buffer, data.byteOffset).getBigUint64(0, true));
          await this.#backend.setEndOfFile(open.hostHandleId, sz);
        }
        return;
      }
      case SMB1_FILE_INFO.SET_ALLOCATION_INFO:
      case SMB1_FILE_INFO.PASSTHRU_ALLOCATION:
        return;
      case SMB1_FILE_INFO.PASSTHRU_RENAME: {
        // [MS-FSCC] §2.4.42.1 FileRenameInformation for SMB1:
        // ReplaceIfExists(1), Reserved(3), RootDirectory(4), FileNameLength(4), FileName
        if (data.length >= 12) {
          const rdv = new DataView(data.buffer, data.byteOffset);
          const replace = u8(data, 0) !== 0;
          const nameLen = rdv.getUint32(8, true);
          if (12 + nameLen <= data.length) {
            const target = decodeUtf16Le(data.subarray(12, 12 + nameLen));
            await this.#backend.rename(open.hostHandleId, target, replace);
          }
        }
        return;
      }
      default:
        throw new SmbStatusError(
          NTSTATUS.INVALID_INFO_CLASS,
          `unsupported set level 0x${level.toString(16)}`,
        );
    }
  }

  /** [MS-CIFS] §2.2.4.9 SMB_COM_QUERY_INFORMATION (Win9x stat by path). */
  async #handleQueryInformation(
    hdr: Smb1Header,
    data: Uint8Array,
    dataOff: number,
    unicode: boolean,
  ) {
    const tree = this.#requireDiskTree(hdr.tid);
    const relPath = readSmbString(data, 1, unicode, dataOff).text;
    const opened = await this.#backend.open({
      ownerSession: this.#sessionKey(hdr.uid),
      serverName: tree.serverName,
      shareName: tree.shareName,
      relativePath: relPath,
      desiredAccess: ACCESS_MASK.FILE_READ_ATTRIBUTES,
      createDisposition: CREATE_DISP.OPEN,
      createOptions: 0,
    });
    await this.#backend.closeHandle(opened.handleId, false);
    const rWords = new Uint8Array(20); // WordCount = 10
    const rdv = new DataView(rWords.buffer);
    rdv.setUint16(0, opened.stat.attributes & 0xffff, true);
    rdv.setUint32(2, Math.floor(opened.stat.modifiedMs / 1000) >>> 0, true);
    rdv.setUint32(6, opened.stat.size >>> 0, true);
    return { status: NTSTATUS.SUCCESS, words: rWords, data: new Uint8Array(0) };
  }

  /** [MS-CIFS] §2.2.4.30 SMB_COM_QUERY_INFORMATION2 (Win9x stat by FID). */
  async #handleQueryInformation2(_hdr: Smb1Header, words: Uint8Array) {
    if (words.length < 2) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "short qinfo2");
    const fid = new DataView(words.buffer, words.byteOffset).getUint16(0, true);
    const open = this.#opens.get(fid);
    if (!open || open.hostHandleId === null)
      throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "bad fid");
    const st = await this.#backend.statHandle(open.hostHandleId);
    const c = encodeDosDateTime(st.createdMs);
    const m = encodeDosDateTime(st.modifiedMs);
    const rWords = new Uint8Array(22); // WordCount = 11
    const rdv = new DataView(rWords.buffer);
    rdv.setUint16(0, c.date, true);
    rdv.setUint16(2, c.time, true);
    rdv.setUint16(4, m.date, true);
    rdv.setUint16(6, m.time, true);
    rdv.setUint16(8, m.date, true);
    rdv.setUint16(10, m.time, true);
    rdv.setUint32(12, st.size >>> 0, true);
    rdv.setUint32(16, st.allocationSize >>> 0, true);
    rdv.setUint16(20, st.attributes & 0xffff, true);
    return { status: NTSTATUS.SUCCESS, words: rWords, data: new Uint8Array(0) };
  }

  /** [MS-CIFS] §2.2.4.58 SMB_COM_QUERY_INFORMATION_DISK (Win9x disk space). */
  async #handleQueryInformationDisk(hdr: Smb1Header) {
    const tree = this.#requireDiskTree(hdr.tid);
    const sp = await this.#backend.fsSpace(tree.serverName, tree.shareName);
    const unitBytes = 32768; // 64 sectors * 512 bytes
    const rWords = new Uint8Array(10); // WordCount = 5
    const rdv = new DataView(rWords.buffer);
    rdv.setUint16(0, Math.min(0xffff, Math.floor(sp.totalBytes / unitBytes)), true);
    rdv.setUint16(2, 64, true); // BlocksPerUnit
    rdv.setUint16(4, 512, true); // BlockSize
    rdv.setUint16(6, Math.min(0xffff, Math.floor(sp.freeBytes / unitBytes)), true);
    return { status: NTSTATUS.SUCCESS, words: rWords, data: new Uint8Array(0) };
  }
}

function buildTransReply(
  params: Uint8Array,
  data: Uint8Array,
): {
  readonly status: number;
  readonly words: Uint8Array;
  readonly data: Uint8Array;
} {
  const words = new Uint8Array(20); // WordCount = 10
  const dv = new DataView(words.buffer);
  const baseDataOff = SMB1_HEADER_SIZE + 1 + words.length + 2;
  const paramOff = baseDataOff;
  const dataOff = paramOff + params.length;
  dv.setUint16(0, params.length, true); // TotalParameterCount
  dv.setUint16(2, data.length, true); // TotalDataCount
  dv.setUint16(6, params.length, true); // ParameterCount
  dv.setUint16(8, paramOff, true); // ParameterOffset
  dv.setUint16(10, 0, true); // ParameterDisplacement
  dv.setUint16(12, data.length, true); // DataCount
  dv.setUint16(14, dataOff, true); // DataOffset
  dv.setUint16(16, 0, true); // DataDisplacement
  words[18] = 0; // SetupCount
  return { status: NTSTATUS.SUCCESS, words, data: concatBytes(params, data) };
}

function encodeNtCreateRespWords(
  fid: number,
  createAction: number,
  stat: SmbFileStat,
  fileType: number,
): Uint8Array {
  // [MS-CIFS] §2.2.4.64.2 WordCount = 34 (68 bytes)
  const w = new Uint8Array(68);
  const dv = new DataView(w.buffer);
  w[0] = SMB1_CMD.NO_ANDX_COMMAND;
  w[4] = 0; // OpLockLevel = none
  dv.setUint16(5, fid, true);
  dv.setUint32(7, createAction >>> 0, true);
  const c = unixMsToFiletime(stat.createdMs);
  const m = unixMsToFiletime(stat.modifiedMs);
  dv.setBigUint64(11, c, true);
  dv.setBigUint64(19, m, true);
  dv.setBigUint64(27, m, true);
  dv.setBigUint64(35, m, true);
  dv.setUint32(43, stat.attributes >>> 0, true);
  dv.setBigUint64(47, BigInt(stat.allocationSize), true);
  dv.setBigUint64(55, BigInt(stat.size), true);
  dv.setUint16(63, fileType, true);
  dv.setUint16(65, fileType === 2 ? 0x05ff : 0, true); // NMPipeStatus
  w[67] = stat.isDir ? 1 : 0;
  return w;
}

function encodeSmb1FileInfo(
  level: number,
  stat: SmbFileStat,
  relName: string,
  deletePending: boolean,
): Uint8Array {
  switch (level) {
    case SMB1_FILE_INFO.STANDARD:
    case SMB1_FILE_INFO.QUERY_EA_SIZE: {
      const c = encodeDosDateTime(stat.createdMs);
      const m = encodeDosDateTime(stat.modifiedMs);
      const out = new Uint8Array(level === SMB1_FILE_INFO.QUERY_EA_SIZE ? 26 : 22);
      const dv = new DataView(out.buffer);
      dv.setUint16(0, c.date, true);
      dv.setUint16(2, c.time, true);
      dv.setUint16(4, m.date, true);
      dv.setUint16(6, m.time, true);
      dv.setUint16(8, m.date, true);
      dv.setUint16(10, m.time, true);
      dv.setUint32(12, stat.size >>> 0, true);
      dv.setUint32(16, stat.allocationSize >>> 0, true);
      dv.setUint16(20, stat.attributes & 0xffff, true);
      return out;
    }
    case SMB1_FILE_INFO.QUERY_BASIC_INFO:
    case SMB1_FILE_INFO.PASSTHRU_BASIC:
      return encodeFileBasicInfo(stat);
    case SMB1_FILE_INFO.QUERY_STANDARD_INFO:
    case SMB1_FILE_INFO.PASSTHRU_STANDARD:
      return encodeFileStandardInfo(stat, deletePending);
    case SMB1_FILE_INFO.QUERY_EA_INFO:
    case SMB1_FILE_INFO.PASSTHRU_EA:
      return new Uint8Array(4);
    case SMB1_FILE_INFO.QUERY_NAME_INFO:
    case SMB1_FILE_INFO.PASSTHRU_NAME: {
      const nb = encodeUtf16Le(relName.startsWith("\\") ? relName : `\\${relName}`);
      const out = new Uint8Array(4 + nb.length);
      new DataView(out.buffer).setUint32(0, nb.length, true);
      out.set(nb, 4);
      return out;
    }
    case SMB1_FILE_INFO.QUERY_ALT_NAME_INFO:
    case SMB1_FILE_INFO.PASSTHRU_ALT_NAME: {
      // [MS-FSCC] §2.1.5 FILE_NAME_INFORMATION (short/alt name; return leaf name).
      const leaf = relName.replace(/^\\+/, "").split("\\").pop() ?? "";
      const nb = encodeUtf16Le(leaf);
      const out = new Uint8Array(4 + nb.length);
      new DataView(out.buffer).setUint32(0, nb.length, true);
      out.set(nb, 4);
      return out;
    }
    case SMB1_FILE_INFO.QUERY_STREAM_INFO:
    case SMB1_FILE_INFO.PASSTHRU_STREAM: {
      // [MS-FSCC] §2.4.44 FileStreamInformation: single default "::$DATA" stream for files.
      if (stat.isDir) return new Uint8Array(0);
      const sName = encodeUtf16Le("::$DATA");
      const out = new Uint8Array(24 + sName.length);
      const dv = new DataView(out.buffer);
      dv.setUint32(0, 0, true); // NextEntryOffset
      dv.setUint32(4, sName.length, true); // StreamNameLength
      dv.setBigUint64(8, BigInt(stat.size), true); // StreamSize
      dv.setBigUint64(16, BigInt(stat.allocationSize), true); // StreamAllocationSize
      out.set(sName, 24);
      return out;
    }
    case SMB1_FILE_INFO.PASSTHRU_ACCESS: {
      const out = new Uint8Array(4);
      new DataView(out.buffer).setUint32(0, ACCESS_MASK.FILE_READ_DATA, true);
      return out;
    }
    case SMB1_FILE_INFO.PASSTHRU_POSITION:
      return new Uint8Array(8);
    case SMB1_FILE_INFO.PASSTHRU_MODE:
    case SMB1_FILE_INFO.PASSTHRU_ALIGNMENT:
      return new Uint8Array(4);
    case SMB1_FILE_INFO.PASSTHRU_COMPRESSION: {
      // [MS-FSCC] §2.4.9 FileCompressionInformation (16 bytes, uncompressed).
      const out = new Uint8Array(16);
      new DataView(out.buffer).setBigUint64(0, BigInt(stat.size), true);
      return out;
    }
    case SMB1_FILE_INFO.PASSTHRU_ATTR_TAG: {
      // [MS-FSCC] §2.4.6 FileAttributeTagInformation (8 bytes).
      const out = new Uint8Array(8);
      new DataView(out.buffer).setUint32(0, stat.attributes >>> 0, true);
      return out;
    }
    case SMB1_FILE_INFO.QUERY_ALL_INFO:
    case SMB1_FILE_INFO.PASSTHRU_ALL:
      return encodeFileAllInfo(stat, relName, ACCESS_MASK.FILE_READ_DATA, deletePending);
    case SMB1_FILE_INFO.PASSTHRU_NETWORK_OPEN:
      return encodeFileNetworkOpenInfo(stat);
    case SMB1_FILE_INFO.PASSTHRU_INTERNAL: {
      const out = new Uint8Array(8);
      new DataView(out.buffer).setBigUint64(0, stat.indexNumber, true);
      return out;
    }
    default:
      throw new SmbStatusError(
        NTSTATUS.INVALID_INFO_CLASS,
        `unsupported file level 0x${level.toString(16)}`,
      );
  }
}

/** Encode TRANS2_FIND_FIRST2 / FIND_NEXT2 entries for both classic Win9x and NT levels. */
export function encodeSmb1FindEntries(
  infoLevel: number,
  entries: readonly SmbFileStat[],
  startIndex: number,
  maxCount: number,
  maxBytes: number,
  unicode: boolean,
): { readonly buffer: Uint8Array; readonly count: number; readonly lastNameOffset: number } {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let count = 0;
  let lastNameOffset = 0;

  for (let i = startIndex; i < entries.length && count < maxCount; i++) {
    const e = entries[i];
    if (!e) break;
    const raw = encodeSingleSmb1FindEntry(infoLevel, e, i + 1, unicode);
    if (count > 0 && total + raw.length > maxBytes) break;

    // For NT info levels (0x0101..0x0106), previous entry's NextEntryOffset must be patched.
    if (infoLevel >= 0x0101 && chunks.length > 0) {
      const prev = chunks[chunks.length - 1];
      if (prev) {
        const padded = (prev.length + 7) & ~7;
        const expanded = new Uint8Array(padded);
        expanded.set(prev, 0);
        new DataView(expanded.buffer).setUint32(0, padded, true);
        total += padded - prev.length;
        chunks[chunks.length - 1] = expanded;
      }
      if (total + raw.length > maxBytes) {
        const prevLast = chunks[chunks.length - 1];
        if (prevLast) new DataView(prevLast.buffer).setUint32(0, 0, true);
        break;
      }
    }

    lastNameOffset = total;
    chunks.push(raw);
    total += raw.length;
    count++;
  }

  return { buffer: concatBytes(...chunks), count, lastNameOffset };
}

function encodeSingleSmb1FindEntry(
  infoLevel: number,
  e: SmbFileStat,
  fileIndex: number,
  unicode: boolean,
): Uint8Array {
  const nameBytes = unicode ? encodeUtf16Le(e.name) : encodeOem(e.name);
  const nullTermLen = unicode ? 2 : 1;

  if (infoLevel === SMB1_FIND_INFO.STANDARD || infoLevel === SMB1_FIND_INFO.QUERY_EA_SIZE) {
    // [MS-CIFS] §2.2.8.1.1 SMB_INFO_STANDARD (no resume key):
    // CreationDate(2) CreationTime(2) LastAccessDate(2) LastAccessTime(2)
    // LastWriteDate(2) LastWriteTime(2) DataSize(4) AllocationSize(4)
    // Attributes(2) [EaSize(4)] FileNameLength(1) FileName (null-terminated)
    const c = encodeDosDateTime(e.createdMs);
    const m = encodeDosDateTime(e.modifiedMs);
    const fixed = infoLevel === SMB1_FIND_INFO.QUERY_EA_SIZE ? 26 : 22;
    const out = new Uint8Array(fixed + 1 + nameBytes.length + nullTermLen);
    const dv = new DataView(out.buffer);
    dv.setUint16(0, c.date, true);
    dv.setUint16(2, c.time, true);
    dv.setUint16(4, m.date, true);
    dv.setUint16(6, m.time, true);
    dv.setUint16(8, m.date, true);
    dv.setUint16(10, m.time, true);
    dv.setUint32(12, e.size >>> 0, true);
    dv.setUint32(16, e.allocationSize >>> 0, true);
    dv.setUint16(20, e.attributes & 0xffff, true);
    out[fixed] = nameBytes.length & 0xff;
    out.set(nameBytes, fixed + 1);
    return out;
  }

  if (infoLevel === SMB1_FIND_INFO.NAMES_INFO) {
    const out = new Uint8Array(12 + nameBytes.length + nullTermLen);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0, true);
    dv.setUint32(4, fileIndex, true);
    dv.setUint32(8, nameBytes.length, true);
    out.set(nameBytes, 12);
    return out;
  }

  let fixed = 64;
  if (infoLevel === SMB1_FIND_INFO.FULL_DIRECTORY_INFO) fixed = 68;
  else if (infoLevel === SMB1_FIND_INFO.ID_FULL_DIRECTORY_INFO) fixed = 80;
  else if (infoLevel === SMB1_FIND_INFO.BOTH_DIRECTORY_INFO) fixed = 94;
  else if (infoLevel === SMB1_FIND_INFO.ID_BOTH_DIRECTORY_INFO) fixed = 104;

  const out = new Uint8Array(fixed + nameBytes.length + nullTermLen);
  const dv = new DataView(out.buffer);
  const c = unixMsToFiletime(e.createdMs);
  const m = unixMsToFiletime(e.modifiedMs);
  dv.setUint32(0, 0, true); // NextEntryOffset
  dv.setUint32(4, fileIndex, true); // FileIndex
  dv.setBigUint64(8, c, true);
  dv.setBigUint64(16, m, true);
  dv.setBigUint64(24, m, true);
  dv.setBigUint64(32, m, true);
  dv.setBigUint64(40, BigInt(e.size), true);
  dv.setBigUint64(48, BigInt(e.allocationSize), true);
  dv.setUint32(56, e.attributes >>> 0, true);
  dv.setUint32(60, nameBytes.length, true);
  if (infoLevel === SMB1_FIND_INFO.ID_FULL_DIRECTORY_INFO) {
    dv.setBigUint64(72, e.indexNumber, true);
  } else if (infoLevel === SMB1_FIND_INFO.ID_BOTH_DIRECTORY_INFO) {
    dv.setBigUint64(96, e.indexNumber, true);
  }
  out.set(nameBytes, fixed);
  return out;
}

/** Decode TRANS2_FIND_FIRST2 / FIND_NEXT2 response entries (used by SMB1 client). */
export function parseSmb1FindEntries(
  infoLevel: number,
  buf: Uint8Array,
  unicode: boolean,
): SmbFileStat[] {
  const out: SmbFileStat[] = [];
  let off = 0;
  if (
    infoLevel === SMB1_FIND_INFO.BOTH_DIRECTORY_INFO ||
    infoLevel === SMB1_FIND_INFO.DIRECTORY_INFO ||
    infoLevel === SMB1_FIND_INFO.FULL_DIRECTORY_INFO
  ) {
    const fixed =
      infoLevel === SMB1_FIND_INFO.BOTH_DIRECTORY_INFO
        ? 94
        : infoLevel === SMB1_FIND_INFO.FULL_DIRECTORY_INFO
          ? 68
          : 64;
    while (off + fixed <= buf.length) {
      const dv = new DataView(buf.buffer, buf.byteOffset + off, buf.length - off);
      const next = dv.getUint32(0, true);
      const createdMs = filetimeToUnixMs(dv.getBigUint64(8, true)) ?? 0;
      const modifiedMs = filetimeToUnixMs(dv.getBigUint64(24, true)) ?? 0;
      const size = Number(dv.getBigUint64(40, true));
      const allocationSize = Number(dv.getBigUint64(48, true));
      const attributes = dv.getUint32(56, true);
      const nameLen = dv.getUint32(60, true);
      if (off + fixed + nameLen > buf.length) break;
      const nameRaw = buf.subarray(off + fixed, off + fixed + nameLen);
      const name = unicode ? decodeUtf16Le(nameRaw, true) : decodeOem(nameRaw, true);
      out.push({
        name,
        isDir: (attributes & FILE_ATTR.DIRECTORY) !== 0,
        size,
        allocationSize,
        attributes,
        createdMs,
        modifiedMs,
        indexNumber: 0n,
      });
      if (next === 0) break;
      if (off + next <= off) break;
      off += next;
    }
  }
  return out;
}
