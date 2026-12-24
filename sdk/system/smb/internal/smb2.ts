// SMB 2.0.2 – 3.1.1 wire codecs ([MS-SMB2]), file/filesystem info encoders and
// decoders ([MS-FSCC]), and the SMB2/3 server connection handler.
//
// All wire-format constants, headers, and processing algorithms below quote
// verbatim from [MS-SMB2] (v20260928) and [MS-FSCC] (v20251121) in
// research/smb-specs/.

import {
  concatBytes,
  constantTimeEqual,
  decodeUtf16Le,
  encodeUtf16Le,
  FILE_ATTR,
  filetimeToUnixMs,
  NTSTATUS,
  SMB2_CMD,
  SMB2_DIALECT,
  u8,
  unixMsToFiletime,
} from "./types.ts";

function msToFiletime(ms: number): bigint {
  return unixMsToFiletime(ms);
}

function filetimeToMs(ft: bigint): number {
  return filetimeToUnixMs(ft) ?? 0;
}

function writeU64Le(dv: DataView, offset: number, val: bigint): void {
  dv.setBigUint64(offset, val, true);
}
import { computeSmb2Signature } from "./crypto.ts";
import {
  buildNtlmChallenge,
  checkNtlmAuthenticate,
  encodeSpnegoNegTokenResp,
  encodeSpnegoServerInit,
  ntlmFirstSignature,
  OID_NTLMSSP,
  parseNtlmMessage,
  SPNEGO_STATE,
  unwrapSpnegoOrRawNtlm,
} from "./ntlm.ts";
import {
  preauthNext,
  PREAUTH_START,
  sealedFor,
  smb3Keys,
  smb3Opener,
  smb3Sealer,
  SMB3_CIPHER_AES128_GCM,
} from "./smb3-keys.ts";
import { parseUncSharePath } from "./names.ts";
import { handleSrvsvcPdu, STYPE, type RpcShareInfo } from "./rpc.ts";
import {
  ACCESS_MASK,
  CREATE_ACTION,
  CREATE_DISP,
  CREATE_OPT,
  SmbStatusError,
  type OpenHandleResult,
  type SmbFileStat,
} from "./shares.ts";

// ---------------------------------------------------------------------------
// [MS-SMB2] §2.2.1.2 SMB2 Packet Header - SYNC
// ---------------------------------------------------------------------------

/**
 * [MS-SMB2] Section 2.2.1.2:
 * "ProtocolId (4 bytes): The protocol identifier. The value MUST be set to
 * 0x424D53FE, also represented as (in network order) 0xFE, 'S', 'M', and 'B'."
 */
export const SMB2_PROTOCOL_ID = 0x424d53fe;

/**
 * [MS-SMB2] Section 2.2.1.2:
 * "StructureSize (2 bytes): This MUST be set to 64, which is the size, in
 * bytes, of the SMB2 header structure."
 */
export const SMB2_HEADER_SIZE = 64;

/** [MS-SMB2] Section 2.2.1.2 Flags field values. */
export const SMB2_FLAG = {
  /** "When set, indicates the message is a response rather than a request." */
  SERVER_TO_REDIR: 0x00000001,
  /** "When set, indicates that this is an ASYNC SMB2 header." */
  ASYNC_COMMAND: 0x00000002,
  /** "When set, indicates that this request is a related operation in a compounded request chain." */
  RELATED_OPERATIONS: 0x00000004,
  /** "When set, indicates that this packet has been signed." */
  SIGNED: 0x00000008,
  /** "When set, indicates that this command is a Distributed File System (DFS) operation." */
  DFS_OPERATIONS: 0x10000000,
  /** "This flag is only valid for the SMB 3.x dialect family. When set, it indicates that this command is a replay operation." */
  REPLAY_OPERATION: 0x20000000,
} as const;

/** [MS-SMB2] Section 2.2.3 & 2.2.4 SecurityMode flags. */
export const SMB2_SECURITY_MODE = {
  /** "When set, indicates that security signatures are enabled on the server." */
  SIGNING_ENABLED: 0x0001,
  /** "When set, indicates that security signatures are required by the server." */
  SIGNING_REQUIRED: 0x0002,
} as const;

/** [MS-SMB2] Section 2.2.3 & 2.2.4 Capabilities flags. */
export const SMB2_GLOBAL_CAP = {
  DFS: 0x00000001,
  LEASING: 0x00000002,
  /** "When set, indicates that the server supports multi-credit operations." */
  LARGE_MTU: 0x00000004,
  MULTI_CHANNEL: 0x00000008,
  PERSISTENT_HANDLES: 0x00000010,
  DIRECTORY_LEASING: 0x00000020,
  ENCRYPTION: 0x00000040,
} as const;

/** [MS-SMB2] Section 2.2.3.1 SMB2 NEGOTIATE_CONTEXT ContextType values. */
export const SMB2_NEG_CTX = {
  /** "The Data field contains a list of preauthentication integrity hash functions as well as an optional salt value, as specified in section 2.2.3.1.1." */
  PREAUTH_INTEGRITY_CAPABILITIES: 0x0001,
  /** "The Data field contains a list of encryption algorithms, as specified in section 2.2.3.1.2." */
  ENCRYPTION_CAPABILITIES: 0x0002,
  COMPRESSION_CAPABILITIES: 0x0003,
  NETNAME_NEGOTIATE_CONTEXT_ID: 0x0005,
  SIGNING_CAPABILITIES: 0x0008,
} as const;

/** [MS-SMB2] Section 2.2.3.1.1 HashAlgorithm SHA-512 = 0x0001. */
export const SMB2_HASH_SHA512 = 0x0001;

/** [MS-SMB2] Section 2.2.6 SessionFlags values. */
export const SMB2_SESSION_FLAG = {
  /** "If set, the client has been authenticated as a guest user." */
  IS_GUEST: 0x0001,
  /** "If set, the client has been authenticated as an anonymous user." */
  IS_NULL: 0x0002,
  /** "If set, the server requires encryption of messages on this session..." */
  ENCRYPT_DATA: 0x0004,
} as const;

/** [MS-SMB2] Section 2.2.10 ShareType values. */
export const SMB2_SHARE_TYPE = {
  /** "Physical disk share." */
  DISK: 0x01,
  /** "Named pipe share." */
  PIPE: 0x02,
  /** "Printer share." */
  PRINT: 0x03,
} as const;

/** [MS-SMB2] Section 2.2.10 ShareFlags values. */
export const SMB2_SHAREFLAG = {
  MANUAL_CACHING: 0x00000000,
  NO_CACHING: 0x00000030,
  /** "The server requires encryption of remote file access messages on this share." */
  ENCRYPT_DATA: 0x00008000,
} as const;

/** [MS-SMB2] Section 2.2.15 & 2.2.16 CLOSE Flags. */
export const SMB2_CLOSE_FLAG = {
  /** "If set, the server MUST set the attribute fields in the response, as specified in section 2.2.16, to valid values." */
  POSTQUERY_ATTRIB: 0x0001,
} as const;

/** [MS-SMB2] Section 2.2.33 QUERY_DIRECTORY Flags. */
export const SMB2_QUERY_DIR_FLAG = {
  /** "The server is requested to restart the enumeration from the beginning as specified in section 3.3.5.18." */
  RESTART_SCANS: 0x01,
  /** "The server is requested to only return the first entry of the search results." */
  RETURN_SINGLE_ENTRY: 0x02,
  /** "The server is requested to return entries beginning at the byte number specified by FileIndex." */
  INDEX_SPECIFIED: 0x04,
  /** "The server is requested to restart the enumeration from the beginning, and the search pattern is to be changed to the provided value." */
  REOPEN: 0x10,
} as const;

/** [MS-SMB2] Section 2.2.37 & 2.2.39 InfoType values. */
export const SMB2_INFO_TYPE = {
  /** "The file information is requested." */
  FILE: 0x01,
  /** "The underlying object store information is requested." */
  FILESYSTEM: 0x02,
  /** "The security information is requested." */
  SECURITY: 0x03,
  /** "The underlying object store quota information is requested." */
  QUOTA: 0x04,
} as const;

/** [MS-FSCC] Section 2.4 FileInformationClass values used by SMB2. */
export const FILE_INFO_CLASS = {
  DIRECTORY: 0x01,
  FULL_DIRECTORY: 0x02,
  BOTH_DIRECTORY: 0x03,
  BASIC: 0x04,
  STANDARD: 0x05,
  INTERNAL: 0x06,
  EA: 0x07,
  ACCESS: 0x08,
  NAME: 0x09,
  RENAME: 0x0a,
  NAMES: 0x0c,
  DISPOSITION: 0x0d,
  POSITION: 0x0e,
  FULL_EA: 0x0f,
  MODE: 0x10,
  ALIGNMENT: 0x11,
  ALL: 0x12,
  ALLOCATION: 0x13,
  END_OF_FILE: 0x14,
  ALTERNATE_NAME: 0x15,
  STREAM: 0x16,
  NETWORK_OPEN: 0x22,
  ATTRIBUTE_TAG: 0x23,
  ID_BOTH_DIRECTORY: 0x25,
  ID_FULL_DIRECTORY: 0x26,
  NORMALIZED_NAME: 0x30,
} as const;

/** [MS-FSCC] Section 2.5 FsInformationClass values used by SMB2. */
export const FS_INFO_CLASS = {
  VOLUME: 0x01,
  SIZE: 0x03,
  DEVICE: 0x04,
  ATTRIBUTE: 0x05,
  FULL_SIZE: 0x07,
  OBJECT_ID: 0x08,
} as const;

/** [MS-SMB2] Section 2.2.31 CtlCode values. */
export const FSCTL = {
  DFS_GET_REFERRALS: 0x00060194,
  PIPE_WAIT: 0x00110018,
  PIPE_TRANSCEIVE: 0x0011c017,
  VALIDATE_NEGOTIATE_INFO: 0x00140204,
  GET_REPARSE_POINT: 0x000900a8,
} as const;

/** 16-byte SMB2_FILEID ({ Persistent, Volatile }). */
export interface Smb2FileId {
  readonly persistent: bigint;
  readonly volatile: bigint;
}

export const COMPOUND_FILE_ID: Smb2FileId = {
  persistent: 0xffffffffffffffffn,
  volatile: 0xffffffffffffffffn,
};

export function isCompoundFileId(id: Smb2FileId): boolean {
  return id.persistent === 0xffffffffffffffffn && id.volatile === 0xffffffffffffffffn;
}

export interface Smb2Header {
  readonly creditCharge: number;
  readonly status: number;
  readonly command: number;
  readonly creditRequest: number;
  readonly flags: number;
  readonly nextCommand: number;
  readonly messageId: bigint;
  readonly treeId: number;
  readonly sessionId: bigint;
  readonly signature: Uint8Array;
}

/** Parse a 64-byte SMB2 SYNC packet header ([MS-SMB2] §2.2.1.2). */
export function parseSmb2Header(buf: Uint8Array, offset = 0): Smb2Header | null {
  if (offset + SMB2_HEADER_SIZE > buf.length) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset + offset, SMB2_HEADER_SIZE);
  if (dv.getUint32(0, true) !== SMB2_PROTOCOL_ID) return null;
  if (dv.getUint16(4, true) !== SMB2_HEADER_SIZE) return null;
  return {
    creditCharge: dv.getUint16(6, true),
    status: dv.getUint32(8, true),
    command: dv.getUint16(12, true),
    creditRequest: dv.getUint16(14, true),
    flags: dv.getUint32(16, true),
    nextCommand: dv.getUint32(20, true),
    messageId: dv.getBigUint64(24, true),
    treeId: dv.getUint32(36, true),
    sessionId: dv.getBigUint64(40, true),
    signature: buf.slice(offset + 48, offset + 64),
  };
}

/** Encode a 64-byte SMB2 SYNC packet header ([MS-SMB2] §2.2.1.2). */
export function encodeSmb2Header(opts: {
  readonly creditCharge?: number;
  readonly status?: number;
  readonly command: number;
  readonly creditRequest?: number;
  readonly creditResponse?: number;
  readonly flags?: number;
  readonly nextCommand?: number;
  readonly messageId: bigint;
  readonly treeId?: number;
  readonly sessionId?: bigint;
}): Uint8Array {
  const out = new Uint8Array(SMB2_HEADER_SIZE);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, SMB2_PROTOCOL_ID, true);
  dv.setUint16(4, SMB2_HEADER_SIZE, true);
  dv.setUint16(6, opts.creditCharge ?? 0, true);
  dv.setUint32(8, (opts.status ?? 0) >>> 0, true);
  dv.setUint16(12, opts.command, true);
  dv.setUint16(14, opts.creditResponse ?? opts.creditRequest ?? 1, true);
  dv.setUint32(16, (opts.flags ?? 0) >>> 0, true);
  dv.setUint32(20, (opts.nextCommand ?? 0) >>> 0, true);
  dv.setBigUint64(24, opts.messageId, true);
  dv.setUint32(32, 0, true); // Reserved
  dv.setUint32(36, (opts.treeId ?? 0) >>> 0, true);
  dv.setBigUint64(40, opts.sessionId ?? 0n, true);
  return out;
}

/**
 * [MS-SMB2] Section 2.2.2 SMB2 ERROR Response:
 * "StructureSize (2 bytes): The server MUST set this field to 9, indicating
 * the size of the response structure, not including the header. The server MUST
 * set it to this value regardless of how long ErrorData[] actually is in the
 * response being sent."
 */
export function encodeSmb2ErrorBody(errorData?: Uint8Array): Uint8Array {
  const data = errorData && errorData.length > 0 ? errorData : new Uint8Array(1);
  const out = new Uint8Array(8 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 9, true); // StructureSize
  out[2] = 0; // ErrorContextCount
  out[3] = 0; // Reserved
  dv.setUint32(4, errorData ? errorData.length : 0, true); // ByteCount
  if (errorData && errorData.length > 0) out.set(errorData, 8);
  return out;
}

function readFileId(dv: DataView, offset: number): Smb2FileId {
  return {
    persistent: dv.getBigUint64(offset, true),
    volatile: dv.getBigUint64(offset + 8, true),
  };
}

function writeFileId(dv: DataView, offset: number, id: Smb2FileId): void {
  dv.setBigUint64(offset, id.persistent, true);
  dv.setBigUint64(offset + 8, id.volatile, true);
}

function align8(n: number): number {
  return (n + 7) & ~7;
}

// ---------------------------------------------------------------------------
// [MS-FSCC] §2.4 & §2.5 File and Filesystem Info Encoders / Decoders
// ---------------------------------------------------------------------------

/** [MS-FSCC] §2.4.7 FileBasicInformation (40 bytes). */
export function encodeFileBasicInfo(stat: SmbFileStat): Uint8Array {
  const out = new Uint8Array(40);
  const dv = new DataView(out.buffer);
  const c = msToFiletime(stat.createdMs);
  const m = msToFiletime(stat.modifiedMs);
  writeU64Le(dv, 0, c); // CreationTime
  writeU64Le(dv, 8, m); // LastAccessTime
  writeU64Le(dv, 16, m); // LastWriteTime
  writeU64Le(dv, 24, m); // ChangeTime
  dv.setUint32(32, stat.attributes >>> 0, true);
  dv.setUint32(36, 0, true); // Reserved
  return out;
}

/** [MS-FSCC] §2.4.47 FileStandardInformation (24 bytes). */
export function encodeFileStandardInfo(stat: SmbFileStat, deletePending = false): Uint8Array {
  const out = new Uint8Array(24);
  const dv = new DataView(out.buffer);
  writeU64Le(dv, 0, BigInt(stat.allocationSize));
  writeU64Le(dv, 8, BigInt(stat.size));
  dv.setUint32(16, 1, true); // NumberOfLinks
  out[20] = deletePending ? 1 : 0; // DeletePending
  out[21] = stat.isDir ? 1 : 0; // Directory
  dv.setUint16(22, 0, true); // Reserved
  return out;
}

/** [MS-FSCC] §2.4.27 FileInternalInformation (8 bytes). */
export function encodeFileInternalInfo(stat: SmbFileStat): Uint8Array {
  const out = new Uint8Array(8);
  writeU64Le(new DataView(out.buffer), 0, stat.indexNumber);
  return out;
}

/** [MS-FSCC] §2.4.34 FileNetworkOpenInformation (56 bytes). */
export function encodeFileNetworkOpenInfo(stat: SmbFileStat): Uint8Array {
  const out = new Uint8Array(56);
  const dv = new DataView(out.buffer);
  const c = msToFiletime(stat.createdMs);
  const m = msToFiletime(stat.modifiedMs);
  writeU64Le(dv, 0, c);
  writeU64Le(dv, 8, m);
  writeU64Le(dv, 16, m);
  writeU64Le(dv, 24, m);
  writeU64Le(dv, 32, BigInt(stat.allocationSize));
  writeU64Le(dv, 40, BigInt(stat.size));
  dv.setUint32(48, stat.attributes >>> 0, true);
  dv.setUint32(52, 0, true);
  return out;
}

/** [MS-FSCC] §2.4.2 FileAllInformation. */
export function encodeFileAllInfo(
  stat: SmbFileStat,
  relName: string,
  accessFlags: number,
  deletePending = false,
): Uint8Array {
  const nameBytes = encodeUtf16Le(relName.startsWith("\\") ? relName : `\\${relName}`);
  const out = new Uint8Array(100 + nameBytes.length);
  const dv = new DataView(out.buffer);
  out.set(encodeFileBasicInfo(stat), 0); // 0..39 (40 bytes)
  out.set(encodeFileStandardInfo(stat, deletePending), 40); // 40..63 (24 bytes)
  writeU64Le(dv, 64, stat.indexNumber); // InternalInformation (8 bytes)
  dv.setUint32(72, 0, true); // EaInformation (4 bytes)
  dv.setUint32(76, accessFlags >>> 0, true); // AccessInformation (4 bytes)
  writeU64Le(dv, 80, 0n); // PositionInformation (8 bytes)
  dv.setUint32(88, 0, true); // ModeInformation (4 bytes)
  dv.setUint32(92, 0, true); // AlignmentInformation (4 bytes)
  dv.setUint32(96, nameBytes.length, true); // NameInformation.FileNameLength
  out.set(nameBytes, 100);
  return out;
}

/** [MS-FSCC] §2.4.49 FileStreamInformation (default ::$DATA stream for files). */
export function encodeFileStreamInfo(stat: SmbFileStat): Uint8Array {
  if (stat.isDir) return new Uint8Array(0);
  const nameBytes = encodeUtf16Le("::$DATA");
  const out = new Uint8Array(24 + nameBytes.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0, true); // NextEntryOffset
  dv.setUint32(4, nameBytes.length, true); // StreamNameLength
  writeU64Le(dv, 8, BigInt(stat.size)); // StreamSize
  writeU64Le(dv, 16, BigInt(stat.allocationSize)); // StreamAllocationSize
  out.set(nameBytes, 24);
  return out;
}

/**
 * [MS-FSCC] §2.4.8 / §2.4.10 / §2.4.15 / §2.4.22 / §2.4.24 / §2.4.33
 * Directory enumeration buffer encoder:
 * "When multiple FILE_ID_BOTH_DIR_INFORMATION data elements are present in the
 * buffer, each MUST be aligned on an 8-byte boundary. Any bytes inserted for
 * alignment SHOULD be set to zero, and the receiver MUST ignore them. No
 * padding is required following the last data element."
 */
export function encodeDirectoryEntries(
  infoClass: number,
  entries: readonly SmbFileStat[],
  maxBytes: number,
): { readonly buffer: Uint8Array; readonly count: number } {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let count = 0;

  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e) break;
    const raw = encodeSingleDirEntry(infoClass, e, i + 1);
    const paddedLen = align8(raw.length);
    // For the last entry, no trailing padding is required.
    const needed = count === 0 ? raw.length : total + raw.length;
    if (needed > maxBytes) {
      if (count === 0) break; // buffer too small for even one entry
      break;
    }
    if (chunks.length > 0) {
      // Pad previous entry to 8 bytes and set its NextEntryOffset.
      const prev = chunks[chunks.length - 1];
      if (prev) {
        const prevPadded = align8(prev.length);
        const expanded = new Uint8Array(prevPadded);
        expanded.set(prev, 0);
        new DataView(expanded.buffer).setUint32(0, prevPadded, true);
        total += prevPadded - prev.length;
        chunks[chunks.length - 1] = expanded;
      }
      if (total + raw.length > maxBytes) {
        // Revert previous NextEntryOffset back to 0 since this entry won't fit.
        const prevLast = chunks[chunks.length - 1];
        if (prevLast) new DataView(prevLast.buffer).setUint32(0, 0, true);
        break;
      }
    }
    chunks.push(raw);
    total += raw.length;
    count++;
    void paddedLen;
  }

  return { buffer: concatBytes(...chunks), count };
}

function encodeSingleDirEntry(infoClass: number, e: SmbFileStat, fileIndex: number): Uint8Array {
  const nameBytes = encodeUtf16Le(e.name);
  const c = msToFiletime(e.createdMs);
  const m = msToFiletime(e.modifiedMs);

  if (infoClass === FILE_INFO_CLASS.NAMES) {
    // [MS-FSCC] §2.4.33 FileNamesInformation: NextEntryOffset(4) FileIndex(4) FileNameLength(4) FileName
    const out = new Uint8Array(12 + nameBytes.length);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 0, true);
    dv.setUint32(4, fileIndex, true);
    dv.setUint32(8, nameBytes.length, true);
    out.set(nameBytes, 12);
    return out;
  }

  let fixedSize = 64;
  if (infoClass === FILE_INFO_CLASS.FULL_DIRECTORY) fixedSize = 68;
  else if (infoClass === FILE_INFO_CLASS.ID_FULL_DIRECTORY) fixedSize = 80;
  else if (infoClass === FILE_INFO_CLASS.BOTH_DIRECTORY) fixedSize = 94;
  else if (infoClass === FILE_INFO_CLASS.ID_BOTH_DIRECTORY) fixedSize = 104;

  const out = new Uint8Array(fixedSize + nameBytes.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0, true); // NextEntryOffset
  dv.setUint32(4, fileIndex, true); // FileIndex
  writeU64Le(dv, 8, c); // CreationTime
  writeU64Le(dv, 16, m); // LastAccessTime
  writeU64Le(dv, 24, m); // LastWriteTime
  writeU64Le(dv, 32, m); // ChangeTime
  writeU64Le(dv, 40, BigInt(e.size)); // EndOfFile
  writeU64Le(dv, 48, BigInt(e.allocationSize)); // AllocationSize
  dv.setUint32(56, e.attributes >>> 0, true); // FileAttributes
  dv.setUint32(60, nameBytes.length, true); // FileNameLength

  if (infoClass === FILE_INFO_CLASS.FULL_DIRECTORY) {
    dv.setUint32(64, 0, true); // EaSize
  } else if (infoClass === FILE_INFO_CLASS.ID_FULL_DIRECTORY) {
    dv.setUint32(64, 0, true); // EaSize
    dv.setUint32(68, 0, true); // Reserved
    writeU64Le(dv, 72, e.indexNumber); // FileId
  } else if (infoClass === FILE_INFO_CLASS.BOTH_DIRECTORY) {
    dv.setUint32(64, 0, true); // EaSize
    out[68] = 0; // ShortNameLength
    out[69] = 0; // Reserved1
    // 70..93: ShortName (24 bytes zero)
  } else if (infoClass === FILE_INFO_CLASS.ID_BOTH_DIRECTORY) {
    dv.setUint32(64, 0, true); // EaSize
    out[68] = 0; // ShortNameLength
    out[69] = 0; // Reserved1
    // 70..93: ShortName (24 bytes zero)
    dv.setUint16(94, 0, true); // Reserved2
    writeU64Le(dv, 96, e.indexNumber); // FileId
  }

  out.set(nameBytes, fixedSize);
  return out;
}

/** A name on a disk has 255 letters at most. */
const MAX_NAME_BYTES = 510;

/** Decode a directory listing buffer returned by QUERY_DIRECTORY (used by SMB2
 *  client). One that is damaged is an error: a part of it would look like the
 *  whole. */
export function parseDirectoryEntries(infoClass: number, buf: Uint8Array): SmbFileStat[] {
  const out: SmbFileStat[] = [];
  const damaged = () => new RangeError("The list of files is damaged");
  if (!buf.length) return out;
  for (let off = 0; ; ) {
    if (off + 12 > buf.length) throw damaged();
    const dv = new DataView(buf.buffer, buf.byteOffset + off, buf.length - off);
    const nextOffset = dv.getUint32(0, true);
    let end: number;
    if (infoClass === FILE_INFO_CLASS.NAMES) {
      const nameLen = dv.getUint32(8, true);
      end = 12 + nameLen;
      if (nameLen > MAX_NAME_BYTES || off + end > buf.length) throw damaged();
      const name = decodeUtf16Le(buf.subarray(off + 12, off + 12 + nameLen));
      out.push({
        name,
        isDir: false,
        size: 0,
        allocationSize: 0,
        attributes: 0,
        createdMs: 0,
        modifiedMs: 0,
        indexNumber: 0n,
      });
    } else {
      let fixedSize = 64;
      let idOff = -1;
      if (infoClass === FILE_INFO_CLASS.FULL_DIRECTORY) fixedSize = 68;
      else if (infoClass === FILE_INFO_CLASS.ID_FULL_DIRECTORY) {
        fixedSize = 80;
        idOff = 72;
      } else if (infoClass === FILE_INFO_CLASS.BOTH_DIRECTORY) fixedSize = 94;
      else if (infoClass === FILE_INFO_CLASS.ID_BOTH_DIRECTORY) {
        fixedSize = 104;
        idOff = 96;
      }
      if (off + fixedSize > buf.length) throw damaged();
      const createdMs = filetimeToMs(dv.getBigUint64(8, true));
      const modifiedMs = filetimeToMs(dv.getBigUint64(24, true));
      const size = Number(dv.getBigUint64(40, true));
      const allocationSize = Number(dv.getBigUint64(48, true));
      const attributes = dv.getUint32(56, true);
      const nameLen = dv.getUint32(60, true);
      end = fixedSize + nameLen;
      if (nameLen > MAX_NAME_BYTES || off + end > buf.length) throw damaged();
      const name = decodeUtf16Le(buf.subarray(off + fixedSize, off + fixedSize + nameLen));
      const indexNumber = idOff >= 0 ? dv.getBigUint64(idOff, true) : 0n;
      out.push({
        name,
        isDir: (attributes & FILE_ATTR.DIRECTORY) !== 0,
        size,
        allocationSize,
        attributes,
        createdMs,
        modifiedMs,
        indexNumber,
      });
    }
    if (nextOffset === 0) return out;
    // The next one begins behind this one, never in it.
    if (nextOffset < end) throw damaged();
    off += nextOffset;
  }
}

/** [MS-FSCC] §2.5.9 FileFsVolumeInformation. */
export function encodeFsVolumeInfo(label: string, serial: number): Uint8Array {
  const labelBytes = encodeUtf16Le(label.slice(0, 32));
  const out = new Uint8Array(18 + labelBytes.length);
  const dv = new DataView(out.buffer);
  writeU64Le(dv, 0, msToFiletime(1_700_000_000_000));
  dv.setUint32(8, serial >>> 0, true);
  dv.setUint32(12, labelBytes.length, true);
  out[16] = 0; // SupportsObjects
  out[17] = 0; // Reserved
  out.set(labelBytes, 18);
  return out;
}

/** [MS-FSCC] §2.5.8 FileFsSizeInformation (24 bytes). */
export function encodeFsSizeInfo(totalBytes: number, freeBytes: number): Uint8Array {
  const bytesPerSector = 512;
  const sectorsPerUnit = 8; // 4 KiB allocation unit
  const unitBytes = bytesPerSector * sectorsPerUnit;
  const out = new Uint8Array(24);
  const dv = new DataView(out.buffer);
  writeU64Le(dv, 0, BigInt(Math.floor(totalBytes / unitBytes)));
  writeU64Le(dv, 8, BigInt(Math.floor(freeBytes / unitBytes)));
  dv.setUint32(16, sectorsPerUnit, true);
  dv.setUint32(20, bytesPerSector, true);
  return out;
}

/** What FileFsFullSizeInformation says, in bytes: `free` for this user. */
export function parseFsFullSizeInfo(buf: Uint8Array): { total: number; free: number } | null {
  if (buf.length < 32) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, 32);
  const unit = dv.getUint32(24, true) * dv.getUint32(28, true);
  return {
    total: Number(dv.getBigUint64(0, true)) * unit,
    free: Number(dv.getBigUint64(8, true)) * unit,
  };
}

/** [MS-FSCC] §2.5.4 FileFsFullSizeInformation (32 bytes). */
export function encodeFsFullSizeInfo(totalBytes: number, freeBytes: number): Uint8Array {
  const bytesPerSector = 512;
  const sectorsPerUnit = 8;
  const unitBytes = bytesPerSector * sectorsPerUnit;
  const availUnits = BigInt(Math.floor(freeBytes / unitBytes));
  const out = new Uint8Array(32);
  const dv = new DataView(out.buffer);
  writeU64Le(dv, 0, BigInt(Math.floor(totalBytes / unitBytes)));
  writeU64Le(dv, 8, availUnits);
  writeU64Le(dv, 16, availUnits);
  dv.setUint32(24, sectorsPerUnit, true);
  dv.setUint32(28, bytesPerSector, true);
  return out;
}

/**
 * [MS-FSCC] §2.5.1 FileFsAttributeInformation:
 * Deliberately clears FILE_NAMED_STREAMS (0x00040000) so Windows Explorer /
 * macOS Finder do not attempt Zone.Identifier or resource-fork alternate
 * data streams on our VFS.
 */
export function encodeFsAttributeInfo(readOnly: boolean): Uint8Array {
  const fsName = encodeUtf16Le("NTFS");
  const out = new Uint8Array(12 + fsName.length);
  const dv = new DataView(out.buffer);
  // FILE_CASE_PRESERVED_NAMES (0x02) | FILE_UNICODE_ON_DISK (0x04) | optional FILE_READ_ONLY_VOLUME (0x80000)
  const attrs = 0x00000002 | 0x00000004 | (readOnly ? 0x00080000 : 0);
  dv.setUint32(0, attrs, true);
  dv.setUint32(4, 255, true); // MaximumComponentNameLength
  dv.setUint32(8, fsName.length, true);
  out.set(fsName, 12);
  return out;
}

/** [MS-FSCC] §2.5.10 FileFsDeviceInformation (8 bytes). */
export function encodeFsDeviceInfo(readOnly: boolean): Uint8Array {
  const out = new Uint8Array(8);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x00000007, true); // FILE_DEVICE_DISK
  dv.setUint32(4, 0x00000020 | (readOnly ? 0x00000002 : 0), true); // FILE_DEVICE_IS_MOUNTED | optional READ_ONLY
  return out;
}

/**
 * Minimal self-relative SECURITY_DESCRIPTOR ([MS-DTYP] §2.4.6) with Everyone
 * (S-1-1-0) owner, group, and permissive read/write DACL so Explorer's
 * Properties dialog and Linux `mount -t cifs` security queries succeed.
 */
export function encodeMinimalSecurityDescriptor(): Uint8Array {
  // Everyone SID S-1-1-0: Revision=1, SubAuthCount=1, Auth=0..0..1, SubAuth=0 (12 bytes)
  const everyoneSid = Uint8Array.from([1, 1, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0]);
  // Header (20) + Owner (12) + Group (12) + DACL (8-byte ACL header + 20-byte ACCESS_ALLOWED_ACE)
  const out = new Uint8Array(20 + 12 + 12 + 28);
  const dv = new DataView(out.buffer);
  out[0] = 1; // Revision
  out[1] = 0; // Sbz1
  dv.setUint16(2, 0x8004, true); // SE_SELF_RELATIVE (0x8000) | SE_DACL_PRESENT (0x0004)
  dv.setUint32(4, 20, true); // OffsetOwner
  dv.setUint32(8, 32, true); // OffsetGroup
  dv.setUint32(12, 0, true); // OffsetSacl
  dv.setUint32(16, 44, true); // OffsetDacl
  out.set(everyoneSid, 20);
  out.set(everyoneSid, 32);
  // ACL header at 44 (8 bytes)
  out[44] = 2; // AclRevision
  out[45] = 0;
  dv.setUint16(46, 28, true); // AclSize
  dv.setUint16(48, 1, true); // AceCount
  dv.setUint16(50, 0, true);
  // ACCESS_ALLOWED_ACE at 52 (20 bytes)
  out[52] = 0; // ACCESS_ALLOWED_ACE_TYPE
  out[53] = 0x03; // OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE
  dv.setUint16(54, 20, true); // AceSize
  dv.setUint32(56, 0x001f01ff, true); // FILE_ALL_ACCESS
  out.set(everyoneSid, 60);
  return out;
}

// ---------------------------------------------------------------------------
// Shared SMB2 Client Request Builders / Response Parsers
// ---------------------------------------------------------------------------

/** Build an SMB2 NEGOTIATE Request ([MS-SMB2] §2.2.3). */
export function buildSmb2NegotiateRequest(opts: {
  readonly messageId: bigint;
  readonly clientGuid: Uint8Array;
  readonly dialects?: readonly number[];
  /** Ways to seal messages that it knows (from 3.1.1 on). */
  readonly ciphers?: readonly number[];
}): Uint8Array {
  const dialects = opts.dialects ?? [
    SMB2_DIALECT.V202,
    SMB2_DIALECT.V210,
    SMB2_DIALECT.V300,
    SMB2_DIALECT.V302,
    SMB2_DIALECT.V311,
  ];
  const has311 = dialects.includes(SMB2_DIALECT.V311);
  const dialectBytesLen = dialects.length * 2;
  const fixedEnd = SMB2_HEADER_SIZE + 36 + dialectBytesLen;
  let negCtxBlock: Uint8Array = new Uint8Array(0);
  let negCtxOffset = 0;
  let negCtxCount = 0;
  let paddingLen = 0;

  if (has311) {
    negCtxOffset = align8(fixedEnd);
    paddingLen = negCtxOffset - fixedEnd;
    // SMB2_PREAUTH_INTEGRITY_CAPABILITIES (SHA-512 + 32-byte salt)
    const salt = new Uint8Array(32);
    crypto.getRandomValues(salt);
    const preauthData = new Uint8Array(4 + 2 + 32);
    const pdv = new DataView(preauthData.buffer);
    pdv.setUint16(0, 1, true); // HashAlgorithmCount
    pdv.setUint16(2, 32, true); // SaltLength
    pdv.setUint16(4, SMB2_HASH_SHA512, true);
    preauthData.set(salt, 6);
    negCtxBlock = encodeNegotiateContext(SMB2_NEG_CTX.PREAUTH_INTEGRITY_CAPABILITIES, preauthData);
    negCtxCount = 1;
    if (opts.ciphers) {
      negCtxBlock = withCiphers(negCtxBlock, opts.ciphers);
      negCtxCount = 2;
    }
  }

  const body = new Uint8Array(36 + dialectBytesLen + paddingLen + negCtxBlock.length);
  const dv = new DataView(body.buffer);
  dv.setUint16(0, 36, true); // StructureSize
  dv.setUint16(2, dialects.length, true); // DialectCount
  dv.setUint16(4, SMB2_SECURITY_MODE.SIGNING_ENABLED, true);
  dv.setUint16(6, 0, true); // Reserved
  // (Samba goes by this, whatever the contexts say.)
  const canSeal = has311 && opts.ciphers ? SMB2_GLOBAL_CAP.ENCRYPTION : 0;
  dv.setUint32(8, SMB2_GLOBAL_CAP.LARGE_MTU | canSeal, true);
  body.set(opts.clientGuid.subarray(0, 16), 12);
  if (has311) {
    dv.setUint32(28, negCtxOffset, true);
    dv.setUint16(32, negCtxCount, true);
    dv.setUint16(34, 0, true);
  }
  for (let i = 0; i < dialects.length; i++) {
    dv.setUint16(36 + i * 2, dialects[i] ?? 0, true);
  }
  if (negCtxBlock.length > 0) {
    body.set(negCtxBlock, 36 + dialectBytesLen + paddingLen);
  }
  const hdr = encodeSmb2Header({
    command: SMB2_CMD.NEGOTIATE,
    creditRequest: 1,
    messageId: opts.messageId,
  });
  return concatBytes(hdr, body);
}

function encodeNegotiateContext(contextType: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + data.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, contextType, true);
  dv.setUint16(2, data.length, true);
  dv.setUint32(4, 0, true);
  out.set(data, 8);
  return out;
}

/** Negotiate contexts, and one more: ENCRYPTION_CAPABILITIES
 *  ([MS-SMB2] §2.2.3.1.2). */
function withCiphers(contexts: Uint8Array, ciphers: readonly number[]): Uint8Array {
  const data = new Uint8Array(2 + ciphers.length * 2);
  const dv = new DataView(data.buffer);
  dv.setUint16(0, ciphers.length, true); // CipherCount
  ciphers.forEach((cipher, i) => {
    dv.setUint16(2 + i * 2, cipher, true);
  });
  const first = new Uint8Array(align8(contexts.length));
  first.set(contexts);
  return concatBytes(first, encodeNegotiateContext(SMB2_NEG_CTX.ENCRYPTION_CAPABILITIES, data));
}

export interface ParsedSmb2NegotiateResponse {
  readonly securityMode: number;
  readonly dialectRevision: number;
  readonly serverGuid: Uint8Array;
  readonly capabilities: number;
  readonly maxTransactSize: number;
  readonly maxReadSize: number;
  readonly maxWriteSize: number;
  readonly securityBuffer: Uint8Array;
  /** The one way to seal messages the server chose, if it did (3.1.1). */
  readonly ciphers: readonly number[];
}

/** Parse an SMB2 NEGOTIATE Response ([MS-SMB2] §2.2.4). */
export function parseSmb2NegotiateResponse(packet: Uint8Array): ParsedSmb2NegotiateResponse | null {
  if (packet.length < SMB2_HEADER_SIZE + 64) return null;
  const dv = new DataView(packet.buffer, packet.byteOffset + SMB2_HEADER_SIZE);
  if (dv.getUint16(0, true) !== 65) return null;
  const secOff = dv.getUint16(56, true);
  const secLen = dv.getUint16(58, true);
  const secBuf =
    secLen > 0 && secOff + secLen <= packet.length
      ? packet.slice(secOff, secOff + secLen)
      : new Uint8Array(0);
  return {
    securityMode: dv.getUint16(2, true),
    dialectRevision: dv.getUint16(4, true),
    serverGuid: packet.slice(SMB2_HEADER_SIZE + 8, SMB2_HEADER_SIZE + 24),
    capabilities: dv.getUint32(24, true),
    maxTransactSize: dv.getUint32(28, true),
    maxReadSize: dv.getUint32(32, true),
    maxWriteSize: dv.getUint32(36, true),
    securityBuffer: secBuf,
    ciphers:
      dv.getUint16(4, true) === SMB2_DIALECT.V311
        ? ciphersIn(packet, dv.getUint32(60, true), dv.getUint16(6, true))
        : [],
  };
}

/** What VALIDATE_NEGOTIATE_INFO says again of a NEGOTIATE request, as it was sent
 *  ([MS-SMB2] §2.2.31.4): Capabilities, Guid, SecurityMode, DialectCount and
 *  Dialects. */
export function negotiateInfoAsked(request: Uint8Array): Uint8Array {
  const body = request.subarray(SMB2_HEADER_SIZE);
  const count = new DataView(body.buffer, body.byteOffset).getUint16(2, true);
  return concatBytes(
    body.subarray(8, 28),
    body.subarray(4, 6),
    body.subarray(2, 4),
    body.subarray(36, 36 + count * 2),
  );
}

/** The same of the server's answer (§2.2.32.6): Capabilities, Guid,
 *  SecurityMode and Dialect. */
export function negotiateInfoAnswered(answer: Uint8Array): Uint8Array {
  const body = answer.subarray(SMB2_HEADER_SIZE);
  return concatBytes(body.subarray(24, 28), body.subarray(8, 24), body.subarray(2, 6));
}

/** Build an SMB2 SESSION_SETUP Request ([MS-SMB2] §2.2.5). */
export function buildSmb2SessionSetupRequest(opts: {
  readonly messageId: bigint;
  readonly sessionId: bigint;
  readonly securityBuffer: Uint8Array;
  readonly signingRequired?: boolean;
}): Uint8Array {
  const secOff = SMB2_HEADER_SIZE + 24;
  const body = new Uint8Array(24 + opts.securityBuffer.length);
  const dv = new DataView(body.buffer);
  dv.setUint16(0, 25, true); // StructureSize
  body[2] = 0; // Flags
  body[3] =
    SMB2_SECURITY_MODE.SIGNING_ENABLED |
    (opts.signingRequired ? SMB2_SECURITY_MODE.SIGNING_REQUIRED : 0);
  dv.setUint32(4, 0, true); // Capabilities
  dv.setUint32(8, 0, true); // Channel
  dv.setUint16(12, secOff, true);
  dv.setUint16(14, opts.securityBuffer.length, true);
  writeU64Le(dv, 16, 0n); // PreviousSessionId
  body.set(opts.securityBuffer, 24);
  const hdr = encodeSmb2Header({
    command: SMB2_CMD.SESSION_SETUP,
    creditRequest: 1,
    messageId: opts.messageId,
    sessionId: opts.sessionId,
  });
  return concatBytes(hdr, body);
}

/** Parse an SMB2 SESSION_SETUP Response ([MS-SMB2] §2.2.6). */
export function parseSmb2SessionSetupResponse(packet: Uint8Array): {
  readonly sessionFlags: number;
  readonly securityBuffer: Uint8Array;
} | null {
  if (packet.length < SMB2_HEADER_SIZE + 8) return null;
  const dv = new DataView(packet.buffer, packet.byteOffset + SMB2_HEADER_SIZE);
  if (dv.getUint16(0, true) !== 9) return null;
  const secOff = dv.getUint16(4, true);
  const secLen = dv.getUint16(6, true);
  return {
    sessionFlags: dv.getUint16(2, true),
    securityBuffer:
      secLen > 0 && secOff + secLen <= packet.length
        ? packet.slice(secOff, secOff + secLen)
        : new Uint8Array(0),
  };
}

/** Build an SMB2 TREE_CONNECT Request ([MS-SMB2] §2.2.9). */
export function buildSmb2TreeConnectRequest(opts: {
  readonly messageId: bigint;
  readonly sessionId: bigint;
  readonly uncPath: string;
}): Uint8Array {
  const pathBytes = encodeUtf16Le(opts.uncPath);
  const body = new Uint8Array(8 + pathBytes.length);
  const dv = new DataView(body.buffer);
  dv.setUint16(0, 9, true); // StructureSize
  dv.setUint16(2, 0, true); // Flags/Reserved
  dv.setUint16(4, SMB2_HEADER_SIZE + 8, true); // PathOffset
  dv.setUint16(6, pathBytes.length, true); // PathLength
  body.set(pathBytes, 8);
  const hdr = encodeSmb2Header({
    command: SMB2_CMD.TREE_CONNECT,
    creditRequest: 1,
    messageId: opts.messageId,
    sessionId: opts.sessionId,
  });
  return concatBytes(hdr, body);
}

/** Parse an SMB2 TREE_CONNECT Response ([MS-SMB2] §2.2.10). */
export function parseSmb2TreeConnectResponse(packet: Uint8Array): {
  readonly shareType: number;
  readonly shareFlags: number;
  readonly capabilities: number;
  readonly maximalAccess: number;
} | null {
  if (packet.length < SMB2_HEADER_SIZE + 16) return null;
  const dv = new DataView(packet.buffer, packet.byteOffset + SMB2_HEADER_SIZE);
  if (dv.getUint16(0, true) !== 16) return null;
  return {
    shareType: u8(packet, SMB2_HEADER_SIZE + 2),
    shareFlags: dv.getUint32(4, true),
    capabilities: dv.getUint32(8, true),
    maximalAccess: dv.getUint32(12, true),
  };
}

/** Build an SMB2 CREATE Request ([MS-SMB2] §2.2.13). */
export function buildSmb2CreateRequest(opts: {
  readonly messageId: bigint;
  readonly sessionId: bigint;
  readonly treeId: number;
  readonly name: string;
  readonly desiredAccess: number;
  readonly fileAttributes?: number;
  readonly shareAccess?: number;
  readonly createDisposition: number;
  readonly createOptions?: number;
}): Uint8Array {
  const nameBytes = encodeUtf16Le(opts.name);
  const bufLen = Math.max(1, nameBytes.length);
  const body = new Uint8Array(56 + bufLen);
  const dv = new DataView(body.buffer);
  dv.setUint16(0, 57, true); // StructureSize
  body[2] = 0; // SecurityFlags
  body[3] = 0; // RequestedOplockLevel = NONE
  dv.setUint32(4, 2, true); // ImpersonationLevel = Impersonation
  writeU64Le(dv, 8, 0n); // SmbCreateFlags
  writeU64Le(dv, 16, 0n); // Reserved
  dv.setUint32(24, opts.desiredAccess >>> 0, true);
  dv.setUint32(28, (opts.fileAttributes ?? 0) >>> 0, true);
  dv.setUint32(32, (opts.shareAccess ?? 0x07) >>> 0, true); // READ|WRITE|DELETE
  dv.setUint32(36, opts.createDisposition >>> 0, true);
  dv.setUint32(40, (opts.createOptions ?? 0) >>> 0, true);
  dv.setUint16(44, SMB2_HEADER_SIZE + 56, true); // NameOffset
  dv.setUint16(46, nameBytes.length, true); // NameLength
  dv.setUint32(48, 0, true); // CreateContextsOffset
  dv.setUint32(52, 0, true); // CreateContextsLength
  if (nameBytes.length > 0) body.set(nameBytes, 56);
  const hdr = encodeSmb2Header({
    command: SMB2_CMD.CREATE,
    creditRequest: 1,
    messageId: opts.messageId,
    sessionId: opts.sessionId,
    treeId: opts.treeId,
  });
  return concatBytes(hdr, body);
}

/** Parse an SMB2 CREATE Response ([MS-SMB2] §2.2.14). */
export function parseSmb2CreateResponse(packet: Uint8Array): {
  readonly createAction: number;
  readonly createdMs: number;
  readonly modifiedMs: number;
  readonly allocationSize: number;
  readonly endOfFile: number;
  readonly fileAttributes: number;
  readonly fileId: Smb2FileId;
} | null {
  if (packet.length < SMB2_HEADER_SIZE + 88) return null;
  const dv = new DataView(packet.buffer, packet.byteOffset + SMB2_HEADER_SIZE);
  if (dv.getUint16(0, true) !== 89) return null;
  return {
    createAction: dv.getUint32(4, true),
    createdMs: filetimeToMs(dv.getBigUint64(8, true)),
    modifiedMs: filetimeToMs(dv.getBigUint64(24, true)),
    allocationSize: Number(dv.getBigUint64(40, true)),
    endOfFile: Number(dv.getBigUint64(48, true)),
    fileAttributes: dv.getUint32(56, true),
    fileId: readFileId(dv, 64),
  };
}

/** Build an SMB2 CLOSE Request ([MS-SMB2] §2.2.15). */
export function buildSmb2CloseRequest(opts: {
  readonly messageId: bigint;
  readonly sessionId: bigint;
  readonly treeId: number;
  readonly fileId: Smb2FileId;
  readonly flags?: number;
}): Uint8Array {
  const body = new Uint8Array(24);
  const dv = new DataView(body.buffer);
  dv.setUint16(0, 24, true);
  dv.setUint16(2, opts.flags ?? 0, true);
  dv.setUint32(4, 0, true);
  writeFileId(dv, 8, opts.fileId);
  const hdr = encodeSmb2Header({
    command: SMB2_CMD.CLOSE,
    creditRequest: 1,
    messageId: opts.messageId,
    sessionId: opts.sessionId,
    treeId: opts.treeId,
  });
  return concatBytes(hdr, body);
}

/** Build an SMB2 READ Request ([MS-SMB2] §2.2.19). */
export function buildSmb2ReadRequest(opts: {
  readonly messageId: bigint;
  readonly sessionId: bigint;
  readonly treeId: number;
  readonly fileId: Smb2FileId;
  readonly offset: bigint;
  readonly length: number;
  readonly creditCharge?: number;
}): Uint8Array {
  const body = new Uint8Array(49);
  const dv = new DataView(body.buffer);
  dv.setUint16(0, 49, true); // StructureSize
  body[2] = 0; // Padding
  body[3] = 0; // Flags
  dv.setUint32(4, opts.length >>> 0, true);
  writeU64Le(dv, 8, opts.offset);
  writeFileId(dv, 16, opts.fileId);
  dv.setUint32(32, 0, true); // MinimumCount
  dv.setUint32(36, 0, true); // Channel
  dv.setUint32(40, 0, true); // RemainingBytes
  dv.setUint16(44, 0, true); // ReadChannelInfoOffset
  dv.setUint16(46, 0, true); // ReadChannelInfoLength
  body[48] = 0;
  const hdr = encodeSmb2Header({
    creditCharge: opts.creditCharge ?? 1,
    command: SMB2_CMD.READ,
    creditRequest: opts.creditCharge ?? 1,
    messageId: opts.messageId,
    sessionId: opts.sessionId,
    treeId: opts.treeId,
  });
  return concatBytes(hdr, body);
}

/** Parse an SMB2 READ Response ([MS-SMB2] §2.2.20). */
export function parseSmb2ReadResponse(packet: Uint8Array): Uint8Array | null {
  if (packet.length < SMB2_HEADER_SIZE + 16) return null;
  const dv = new DataView(packet.buffer, packet.byteOffset + SMB2_HEADER_SIZE);
  if (dv.getUint16(0, true) !== 17) return null;
  const dataOff = u8(packet, SMB2_HEADER_SIZE + 2);
  const dataLen = dv.getUint32(4, true);
  if (dataOff + dataLen > packet.length) return null;
  return packet.slice(dataOff, dataOff + dataLen);
}

/** Build an SMB2 WRITE Request ([MS-SMB2] §2.2.21). */
export function buildSmb2WriteRequest(opts: {
  readonly messageId: bigint;
  readonly sessionId: bigint;
  readonly treeId: number;
  readonly fileId: Smb2FileId;
  readonly offset: bigint;
  readonly data: Uint8Array;
  readonly creditCharge?: number;
}): Uint8Array {
  const dataOff = SMB2_HEADER_SIZE + 48;
  const body = new Uint8Array(48 + opts.data.length);
  const dv = new DataView(body.buffer);
  dv.setUint16(0, 49, true); // StructureSize
  dv.setUint16(2, dataOff, true); // DataOffset
  dv.setUint32(4, opts.data.length >>> 0, true); // Length
  writeU64Le(dv, 8, opts.offset); // Offset
  writeFileId(dv, 16, opts.fileId);
  dv.setUint32(32, 0, true); // Channel
  dv.setUint32(36, 0, true); // RemainingBytes
  dv.setUint16(40, 0, true); // WriteChannelInfoOffset
  dv.setUint16(42, 0, true); // WriteChannelInfoLength
  dv.setUint32(44, 0, true); // Flags
  body.set(opts.data, 48);
  const hdr = encodeSmb2Header({
    creditCharge: opts.creditCharge ?? 1,
    command: SMB2_CMD.WRITE,
    creditRequest: opts.creditCharge ?? 1,
    messageId: opts.messageId,
    sessionId: opts.sessionId,
    treeId: opts.treeId,
  });
  return concatBytes(hdr, body);
}

/** Parse an SMB2 WRITE Response ([MS-SMB2] §2.2.22). */
export function parseSmb2WriteResponse(packet: Uint8Array): number | null {
  if (packet.length < SMB2_HEADER_SIZE + 16) return null;
  const dv = new DataView(packet.buffer, packet.byteOffset + SMB2_HEADER_SIZE);
  if (dv.getUint16(0, true) !== 17) return null;
  return dv.getUint32(4, true);
}

/** Build an SMB2 QUERY_DIRECTORY Request ([MS-SMB2] §2.2.33). */
export function buildSmb2QueryDirRequest(opts: {
  readonly messageId: bigint;
  readonly sessionId: bigint;
  readonly treeId: number;
  readonly fileId: Smb2FileId;
  readonly infoClass?: number;
  readonly flags?: number;
  readonly pattern?: string;
  readonly maxOutput?: number;
}): Uint8Array {
  const patBytes = encodeUtf16Le(opts.pattern ?? "*");
  const body = new Uint8Array(32 + Math.max(1, patBytes.length));
  const dv = new DataView(body.buffer);
  dv.setUint16(0, 33, true); // StructureSize
  body[2] = opts.infoClass ?? FILE_INFO_CLASS.ID_BOTH_DIRECTORY;
  body[3] = opts.flags ?? 0;
  dv.setUint32(4, 0, true); // FileIndex
  writeFileId(dv, 8, opts.fileId);
  dv.setUint16(24, SMB2_HEADER_SIZE + 32, true); // FileNameOffset
  dv.setUint16(26, patBytes.length, true); // FileNameLength
  dv.setUint32(28, opts.maxOutput ?? 65536, true); // OutputBufferLength
  body.set(patBytes, 32);
  const hdr = encodeSmb2Header({
    command: SMB2_CMD.QUERY_DIRECTORY,
    creditRequest: 1,
    messageId: opts.messageId,
    sessionId: opts.sessionId,
    treeId: opts.treeId,
  });
  return concatBytes(hdr, body);
}

/** Parse an SMB2 QUERY_DIRECTORY Response ([MS-SMB2] §2.2.34). */
export function parseSmb2QueryDirResponse(packet: Uint8Array): Uint8Array | null {
  if (packet.length < SMB2_HEADER_SIZE + 8) return null;
  const dv = new DataView(packet.buffer, packet.byteOffset + SMB2_HEADER_SIZE);
  if (dv.getUint16(0, true) !== 9) return null;
  const off = dv.getUint16(2, true);
  const len = dv.getUint32(4, true);
  if (off + len > packet.length) return null;
  return packet.slice(off, off + len);
}

/** Build an SMB2 IOCTL Request ([MS-SMB2] §2.2.31). */
export function buildSmb2IoctlRequest(opts: {
  readonly messageId: bigint;
  readonly sessionId: bigint;
  readonly treeId: number;
  readonly fileId: Smb2FileId;
  readonly ctlCode: number;
  readonly input: Uint8Array;
  readonly maxOutputResponse?: number;
}): Uint8Array {
  const inputOff = SMB2_HEADER_SIZE + 56;
  const body = new Uint8Array(56 + Math.max(1, opts.input.length));
  const dv = new DataView(body.buffer);
  dv.setUint16(0, 57, true); // StructureSize
  dv.setUint16(2, 0, true); // Reserved
  dv.setUint32(4, opts.ctlCode >>> 0, true);
  writeFileId(dv, 8, opts.fileId);
  dv.setUint32(24, inputOff, true); // InputOffset
  dv.setUint32(28, opts.input.length, true); // InputCount
  dv.setUint32(32, 0, true); // MaxInputResponse
  dv.setUint32(36, 0, true); // OutputOffset
  dv.setUint32(40, 0, true); // OutputCount
  dv.setUint32(44, opts.maxOutputResponse ?? 65536, true);
  dv.setUint32(48, 0x00000001, true); // SMB2_0_IOCTL_IS_FSCTL
  dv.setUint32(52, 0, true); // Reserved2
  body.set(opts.input, 56);
  const hdr = encodeSmb2Header({
    command: SMB2_CMD.IOCTL,
    creditRequest: 1,
    messageId: opts.messageId,
    sessionId: opts.sessionId,
    treeId: opts.treeId,
  });
  return concatBytes(hdr, body);
}

/** Parse an SMB2 IOCTL Response ([MS-SMB2] §2.2.32). */
export function parseSmb2IoctlResponse(packet: Uint8Array): Uint8Array | null {
  if (packet.length < SMB2_HEADER_SIZE + 48) return null;
  const dv = new DataView(packet.buffer, packet.byteOffset + SMB2_HEADER_SIZE);
  if (dv.getUint16(0, true) !== 49) return null;
  const outOff = dv.getUint32(32, true);
  const outCount = dv.getUint32(36, true);
  if (outCount === 0) return new Uint8Array(0);
  if (outOff + outCount > packet.length) return null;
  return packet.slice(outOff, outOff + outCount);
}

/** Build an SMB2 SET_INFO Request ([MS-SMB2] §2.2.39). */
export function buildSmb2SetInfoRequest(opts: {
  readonly messageId: bigint;
  readonly sessionId: bigint;
  readonly treeId: number;
  readonly fileId: Smb2FileId;
  readonly infoType: number;
  readonly infoClass: number;
  readonly buffer: Uint8Array;
}): Uint8Array {
  const body = new Uint8Array(32 + Math.max(1, opts.buffer.length));
  const dv = new DataView(body.buffer);
  dv.setUint16(0, 33, true); // StructureSize
  body[2] = opts.infoType;
  body[3] = opts.infoClass;
  dv.setUint32(4, opts.buffer.length, true); // BufferLength
  dv.setUint16(8, SMB2_HEADER_SIZE + 32, true); // BufferOffset
  dv.setUint16(10, 0, true); // Reserved
  dv.setUint32(12, 0, true); // AdditionalInformation
  writeFileId(dv, 16, opts.fileId);
  body.set(opts.buffer, 32);
  const hdr = encodeSmb2Header({
    command: SMB2_CMD.SET_INFO,
    creditRequest: 1,
    messageId: opts.messageId,
    sessionId: opts.sessionId,
    treeId: opts.treeId,
  });
  return concatBytes(hdr, body);
}

/** Build an SMB2 FLUSH Request ([MS-SMB2] §2.2.17). */
export function buildSmb2FlushRequest(opts: {
  readonly messageId: bigint;
  readonly sessionId: bigint;
  readonly treeId: number;
  readonly fileId: Smb2FileId;
}): Uint8Array {
  const body = new Uint8Array(24);
  const dv = new DataView(body.buffer);
  dv.setUint16(0, 24, true); // StructureSize
  writeFileId(dv, 8, opts.fileId);
  const hdr = encodeSmb2Header({
    command: SMB2_CMD.FLUSH,
    creditRequest: 1,
    messageId: opts.messageId,
    sessionId: opts.sessionId,
    treeId: opts.treeId,
  });
  return concatBytes(hdr, body);
}

/** Build an SMB2 QUERY_INFO Request ([MS-SMB2] §2.2.37). */
export function buildSmb2QueryInfoRequest(opts: {
  readonly messageId: bigint;
  readonly sessionId: bigint;
  readonly treeId: number;
  readonly fileId: Smb2FileId;
  readonly infoType: number;
  readonly infoClass: number;
  readonly maxOutput?: number;
}): Uint8Array {
  const body = new Uint8Array(41);
  const dv = new DataView(body.buffer);
  dv.setUint16(0, 41, true); // StructureSize
  body[2] = opts.infoType;
  body[3] = opts.infoClass;
  dv.setUint32(4, opts.maxOutput ?? 65536, true);
  dv.setUint16(8, 0, true); // InputBufferOffset
  dv.setUint16(10, 0, true); // Reserved
  dv.setUint32(12, 0, true); // InputBufferLength
  dv.setUint32(16, 0, true); // AdditionalInformation
  dv.setUint32(20, 0, true); // Flags
  writeFileId(dv, 24, opts.fileId);
  const hdr = encodeSmb2Header({
    command: SMB2_CMD.QUERY_INFO,
    creditRequest: 1,
    messageId: opts.messageId,
    sessionId: opts.sessionId,
    treeId: opts.treeId,
  });
  return concatBytes(hdr, body);
}

/** Parse an SMB2 QUERY_INFO Response ([MS-SMB2] §2.2.38). */
export function parseSmb2QueryInfoResponse(packet: Uint8Array): Uint8Array | null {
  if (packet.length < SMB2_HEADER_SIZE + 8) return null;
  const dv = new DataView(packet.buffer, packet.byteOffset + SMB2_HEADER_SIZE);
  if (dv.getUint16(0, true) !== 9) return null;
  const off = dv.getUint16(2, true);
  const len = dv.getUint32(4, true);
  if (off + len > packet.length) return null;
  return packet.slice(off, off + len);
}

/** Build an SMB2 TREE_DISCONNECT Request ([MS-SMB2] §2.2.11). */
export function buildSmb2TreeDisconnectRequest(opts: {
  readonly messageId: bigint;
  readonly sessionId: bigint;
  readonly treeId: number;
}): Uint8Array {
  const body = new Uint8Array(4);
  new DataView(body.buffer).setUint16(0, 4, true);
  const hdr = encodeSmb2Header({
    command: SMB2_CMD.TREE_DISCONNECT,
    creditRequest: 1,
    messageId: opts.messageId,
    sessionId: opts.sessionId,
    treeId: opts.treeId,
  });
  return concatBytes(hdr, body);
}

/** Build an SMB2 LOGOFF Request ([MS-SMB2] §2.2.7). */
export function buildSmb2LogoffRequest(opts: {
  readonly messageId: bigint;
  readonly sessionId: bigint;
}): Uint8Array {
  const body = new Uint8Array(4);
  new DataView(body.buffer).setUint16(0, 4, true);
  const hdr = encodeSmb2Header({
    command: SMB2_CMD.LOGOFF,
    creditRequest: 1,
    messageId: opts.messageId,
    sessionId: opts.sessionId,
  });
  return concatBytes(hdr, body);
}

// ---------------------------------------------------------------------------
// Backend contract (decouples Worker wire engine from Page-side ShareHost)
// ---------------------------------------------------------------------------

/**
 * Storage & share-table contract invoked by both SMB2/3 (`smb2.ts`) and SMB1
 * (`smb1.ts`) server connections. Implemented directly by `ShareHost` in unit
 * tests and via Worker RPC on the live stack, plus routed per server name for
 * the YoreNet Peer Gateway.
 */
export interface SmbServerBackend {
  readonly serverName: string;
  readonly workgroup: string;
  readonly serverGuid: Uint8Array;
  readonly comment: string;

  /** List shares advertised on `serverName` (or default local server if null). */
  listShares(serverName: string | null): Promise<readonly RpcShareInfo[]>;

  /** Look up a single share on `serverName` (null if unknown). */
  findShare(
    serverName: string | null,
    shareName: string,
  ): Promise<{ readonly name: string; readonly readOnly: boolean; readonly remark: string } | null>;

  open(params: {
    readonly ownerSession: string;
    readonly serverName: string | null;
    readonly shareName: string;
    readonly relativePath: string;
    readonly desiredAccess: number;
    readonly createDisposition: number;
    readonly createOptions: number;
    /** What others may do with it meanwhile; anything when it is not said. */
    readonly shareAccess?: number;
  }): Promise<OpenHandleResult>;

  read(handleId: number, offset: number, length: number): Promise<Uint8Array>;
  write(handleId: number, offset: number, data: Uint8Array): Promise<number>;
  setEndOfFile(handleId: number, newSize: number): Promise<void>;
  setMtime(handleId: number, mtimeMs: number): Promise<void>;
  setDeleteOnClose(handleId: number, flag: boolean): Promise<void>;
  rename(handleId: number, newRelativePath: string, replaceIfExists: boolean): Promise<void>;
  statHandle(handleId: number): Promise<SmbFileStat>;
  queryDirectory(
    handleId: number,
    pattern: string,
    opts?: { readonly restart?: boolean; readonly single?: boolean; readonly maxEntries?: number },
  ): Promise<readonly SmbFileStat[]>;
  fsSpace(
    serverName: string | null,
    shareName: string,
  ): Promise<{ readonly totalBytes: number; readonly freeBytes: number }>;
  /** Locks parts of a file for one that has it open, and lets go of them. */
  lock?(handleId: number, parts: readonly SmbLock[]): Promise<void>;
  /** Put what was written so far into the file; fails when that can't be done. */
  flush(handleId: number): Promise<void>;
  closeHandle(handleId: number, abort?: boolean): Promise<SmbFileStat | null>;
  closeSession(ownerSession: string, abortWrites: boolean): Promise<void>;
}

/** One part of a file in a LOCK request. */
export interface SmbLock {
  readonly from: number;
  readonly length: number;
  readonly kind: "shared" | "exclusive" | "unlock";
}

/** Who may in, where not everybody is a guest. */
export interface SmbDoor {
  /** What is kept of the password of `user` (`ntPasswordHash`); null when there
   *  is no such user. */
  passwordOf(user: string): Uint8Array | null;
  /** Somebody was refused: waits before they hear it. */
  refused(): Promise<void>;
}

// ---------------------------------------------------------------------------
// SMB2/3 Server Connection State Machine ([MS-SMB2] §3.3.5)
// ---------------------------------------------------------------------------

interface Smb2Session {
  readonly id: bigint;
  readonly key: string;
  authenticated: boolean;
  isGuest: boolean;
  isAnonymous: boolean;
  serverChallenge: Uint8Array;
  /** 3.1.1: the hash over all that was said to make the session. */
  preauth: Uint8Array | null;
  /** The first and second message of NTLM, and the list they came from. */
  offered: { negotiate: Uint8Array; challenge: Uint8Array } | null;
  mechList: Uint8Array | null;
  /** Null for a guest, who has none. */
  keys: SessionKeys | null;
}

interface SessionKeys {
  readonly signing: Uint8Array;
  /** Set when everything of the session is sealed. */
  readonly sealed: {
    open(message: Uint8Array): Promise<Uint8Array | null>;
    seal(message: Uint8Array): Promise<Uint8Array>;
  } | null;
}

interface Smb2Tree {
  readonly id: number;
  readonly sessionId: bigint;
  readonly serverName: string | null;
  readonly shareName: string;
  readonly isIpc: boolean;
  readonly readOnly: boolean;
}

interface Smb2Open {
  readonly fileId: Smb2FileId;
  readonly treeId: number;
  readonly sessionId: bigint;
  readonly relName: string;
  readonly isPipe: boolean;
  readonly pipeName: string;
  readonly hostHandleId: number | null;
  readonly desiredAccess: number;
  deletePending: boolean;
  dirQueriedOnce: boolean;
  /** Entries of a listing that did not fit into the last answer. */
  dirLeft: readonly SmbFileStat[];
  pipeOutQueue: Uint8Array[];
}

/** How much one message reads or writes: of a guest, and of somebody known on a
 *  connection that numbers large messages by their size. */
const MAX_IO_SIZE = 65536;
const LARGE_IO_SIZE = 1024 * 1024;
/** How many messages a client may have under way. */
const GUEST_CREDITS = 64;
const CREDITS = 512;
/** After this many wrong passwords the connection ends. */
const MOST_REFUSALS = 5;
/** How many who have not said a password yet one connection keeps in mind. */
const MOST_PENDING = 4;
/** What may be said before anybody is in. */
const BEFORE_A_SESSION: ReadonlySet<number> = new Set([
  SMB2_CMD.NEGOTIATE,
  SMB2_CMD.SESSION_SETUP,
  SMB2_CMD.ECHO,
  SMB2_CMD.CANCEL,
]);
const SUPPORTED_DIALECTS = [
  SMB2_DIALECT.V311,
  SMB2_DIALECT.V302,
  SMB2_DIALECT.V300,
  SMB2_DIALECT.V210,
  SMB2_DIALECT.V202,
] as const;

/** The newest of `offered` that is spoken here; 0 for none. */
const bestDialect = (offered: ReadonlySet<number>): number =>
  SUPPORTED_DIALECTS.find((dialect) => offered.has(dialect)) ?? 0;

/** How many messages come as one. */
const MOST_TOGETHER = 32;

export class Smb2ServerConnection {
  readonly #backend: SmbServerBackend;
  readonly #connId: string;
  readonly #calledServerName: string | null;

  #dialect = 0;
  #securityMode: number = SMB2_SECURITY_MODE.SIGNING_ENABLED;
  #capabilities = 0;
  #nextSessionId = 1n;
  #nextTreeId = 1;
  #nextFileId = 1n;
  readonly #sessions = new Map<bigint, Smb2Session>();
  readonly #trees = new Map<number, Smb2Tree>();
  readonly #opens = new Map<bigint, Smb2Open>();
  /** Who may in; null where everybody is a guest. */
  readonly #door: SmbDoor | null;
  /** 3.1.1: the hash over how the connection began. */
  #preauth: Uint8Array | null = null;
  /** What the client said of itself then: capabilities, GUID, how it signs. */
  #said: Uint8Array | null = null;
  /** Sealing was agreed on: every session is sealed. */
  #sealing = false;
  #refusals = 0;
  /** With a door: the numbers a message may have, each of them once, and the
   *  next to be granted. A message heard a second time was not sent again by who
   *  wrote it. */
  readonly #numbers = new Set<bigint>([0n]);
  #nextNumber = 1n;
  /** Set once the connection must end after the answer. */
  isOver = false;

  constructor(opts: {
    readonly backend: SmbServerBackend;
    readonly connId: string;
    readonly calledServerName?: string | null;
    readonly door?: SmbDoor | null;
  }) {
    this.#backend = opts.backend;
    this.#door = opts.door ?? null;
    if (this.#door)
      this.#securityMode = SMB2_SECURITY_MODE.SIGNING_ENABLED | SMB2_SECURITY_MODE.SIGNING_REQUIRED;
    this.#connId = opts.connId;
    this.#calledServerName = opts.calledServerName ?? null;
  }

  get dialect(): number {
    return this.#dialect;
  }

  /** Whether anybody has come in. */
  get isIn(): boolean {
    return Array.from(this.#sessions.values()).some(({ authenticated }) => authenticated);
  }

  get #maxIo(): number {
    return this.#door && this.#dialect >= SMB2_DIALECT.V210 ? LARGE_IO_SIZE : MAX_IO_SIZE;
  }

  /**
   * [MS-SMB2] §3.3.5.3.1 & §3.3.5.3.2:
   * Called when an SMB1 SMB_COM_NEGOTIATE proposes "SMB 2.???" or "SMB 2.002".
   * Returns an SMB2 NEGOTIATE Response with DialectRevision = 0x02FF (wildcard)
   * or 0x0202, switching the connection into SMB2 mode.
   */
  handleSmb1UpgradeNegotiate(dialects: readonly string[]): Uint8Array | null {
    const hasWildcard = dialects.includes("SMB 2.???");
    const has202 = dialects.includes("SMB 2.002");
    if (!hasWildcard && !has202) return null;

    // It stands for message 0, and its answer grants the next.
    if (!this.#take(0n, 1)) return null;
    this.#grant(1);
    const chosen = hasWildcard ? SMB2_DIALECT.WILDCARD : SMB2_DIALECT.V202;
    this.#dialect = chosen;
    this.#capabilities = hasWildcard ? SMB2_GLOBAL_CAP.LARGE_MTU : 0;

    return this.#buildNegotiateResponse({
      messageId: 0n,
      dialect: chosen,
      capabilities: this.#capabilities,
      includePreauthContext: false,
    });
  }

  /** Answers one message, sealed or not. */
  async handleMessage(message: Uint8Array): Promise<Uint8Array | null> {
    if (this.isOver) return null;
    const sealedAs = sealedFor(message);
    if (sealedAs === null) return this.#answer(message, null);
    const sealed = this.#sessions.get(sealedAs)?.keys?.sealed;
    const opened = await sealed?.open(message);
    if (!sealed || !opened) {
      this.isOver = true;
      return null;
    }
    const answer = await this.#answer(opened, sealedAs);
    return answer && sealed.seal(answer);
  }

  /** Why a request is not heard: it is not of a session, or somebody else may
   *  have written it. Null when it is. */
  async #refusal(
    request: { readonly hdr: Smb2Header; readonly slice: Uint8Array },
    sessionId: bigint,
    sealedAs: bigint | null,
  ): Promise<number | null> {
    if (BEFORE_A_SESSION.has(request.hdr.command)) return null;
    const session = this.#sessions.get(sessionId);
    if (!session?.authenticated) return NTSTATUS.USER_SESSION_DELETED;
    if (!session.keys) return null;
    const isTheirs =
      sealedAs !== null
        ? sessionId === sealedAs
        : !session.keys.sealed &&
          (request.hdr.flags & SMB2_FLAG.SIGNED) !== 0 &&
          constantTimeEqual(
            await computeSmb2Signature(this.#dialect, session.keys.signing, request.slice),
            request.slice.subarray(48, SMB2_HEADER_SIZE),
          );
    if (isTheirs) return null;
    this.isOver = true;
    return NTSTATUS.ACCESS_DENIED;
  }

  /** `isOver` as it is now, for who has looked at it before a wait. */
  #hasEnded(): boolean {
    return this.isOver;
  }

  /** Uses up the numbers of a message; false when one of them was used before,
   *  or never granted. */
  #take(first: bigint, count: number): boolean {
    if (!this.#door) return true;
    const numbers = Array.from({ length: count }, (_, i) => first + BigInt(i));
    return (
      numbers.every((number) => this.#numbers.has(number)) &&
      numbers.every((number) => this.#numbers.delete(number))
    );
  }

  #grant(count: number): void {
    if (!this.#door) return;
    for (let i = 0; i < count; i++) this.#numbers.add(this.#nextNumber++);
  }

  /** How many numbers a message takes: one for each 64 KiB it moves. */
  #charge(hdr: Smb2Header): number {
    return this.#dialect === SMB2_DIALECT.V202 ? 1 : Math.max(1, hdr.creditCharge);
  }

  /** What is wrong with a request's place among others. */
  #misplaced({ hdr, slice }: { hdr: Smb2Header; slice: Uint8Array }, count: number): number | null {
    if (!this.#door) return null;
    // How a connection begins is said one at a time: the answer to a wrong
    // password must be waited for.
    if (count > 1 && (hdr.command === SMB2_CMD.SESSION_SETUP || hdr.command === SMB2_CMD.NEGOTIATE))
      return NTSTATUS.INVALID_PARAMETER;
    if (
      (hdr.command === SMB2_CMD.READ || hdr.command === SMB2_CMD.WRITE) &&
      slice.length >= SMB2_HEADER_SIZE + 8
    ) {
      const length = new DataView(slice.buffer, slice.byteOffset).getUint32(
        SMB2_HEADER_SIZE + 4,
        true,
      );
      if (length > this.#charge(hdr) * MAX_IO_SIZE) return NTSTATUS.INVALID_PARAMETER;
    }
    return null;
  }

  /**
   * Process one SMB2 message (possibly a compounded chain via `NextCommand`).
   *
   * [MS-SMB2] §3.3.5.2.7:
   * "If the NextCommand field in the SMB2 header of the request is not equal to
   * 0, the server MUST process the received request as a compounded series of
   * requests."
   */
  async #answer(frame: Uint8Array, sealedAs: bigint | null): Promise<Uint8Array | null> {
    const requests: Array<{ hdr: Smb2Header; slice: Uint8Array }> = [];
    let offset = 0;

    while (offset < frame.length) {
      const hdr = parseSmb2Header(frame, offset);
      if (!hdr) return null;
      const end = hdr.nextCommand !== 0 ? offset + hdr.nextCommand : frame.length;
      if (end <= offset || end > frame.length) return null;
      requests.push({ hdr, slice: frame.subarray(offset, end) });
      if (hdr.nextCommand === 0) break;
      offset = end;
    }
    if (requests.length === 0) return null;
    if (requests.length > MOST_TOGETHER) {
      this.isOver = true;
      return null;
    }

    const responses: { packet: Uint8Array; signing: Uint8Array | null }[] = [];
    // [MS-SMB2] §3.3.5.2.7.2:
    // "For the first operation, the identifiers for FileId, SessionId, and
    // TreeId MUST be taken from the received operation. For every subsequent
    // operation, the values used for FileId, SessionId, and TreeId MUST be the
    // ones used in processing the previous operation or generated for the
    // previous resulting response."
    let compoundSessionId = 0n;
    let compoundTreeId = 0;
    let compoundFileId: Smb2FileId | null = null;
    let prevFailedStatus: number | null = null;

    for (let i = 0; i < requests.length && !this.isOver; i++) {
      const req = requests[i];
      if (!req) break;
      const isRelated = (req.hdr.flags & SMB2_FLAG.RELATED_OPERATIONS) !== 0;
      const effSessionId = isRelated && i > 0 ? compoundSessionId : req.hdr.sessionId;
      const effTreeId = isRelated && i > 0 ? compoundTreeId : req.hdr.treeId;
      const effFileId = isRelated && i > 0 ? compoundFileId : null;

      let res: {
        packet: Uint8Array | null;
        status: number;
        sessionId: bigint;
        treeId: number;
        fileId: Smb2FileId | null;
      };

      // (One that logs off is answered with the key it had.)
      const keysBefore = this.#sessions.get(effSessionId)?.keys;
      const refused = await this.#refusal(req, effSessionId, sealedAs);
      // (Refusing one can end the connection. One that cancels another has the
      // number of that.)
      if (
        !this.#hasEnded() &&
        req.hdr.command !== SMB2_CMD.CANCEL &&
        !this.#take(req.hdr.messageId, this.#charge(req.hdr))
      ) {
        this.isOver = true;
        break;
      }
      const failed =
        refused ??
        (isRelated && i > 0 ? prevFailedStatus : null) ??
        this.#misplaced(req, requests.length);
      const credits = this.#credits(req.hdr);
      if (failed !== null && req.hdr.command === SMB2_CMD.CANCEL) continue;
      if (failed !== null) {
        // [MS-SMB2] §3.3.5.2.7.2: propagate failure of previous related op.
        const errHdr = encodeSmb2Header({
          command: req.hdr.command,
          status: failed,
          creditResponse: credits,
          flags:
            SMB2_FLAG.SERVER_TO_REDIR | (isRelated && i > 0 ? SMB2_FLAG.RELATED_OPERATIONS : 0),
          messageId: req.hdr.messageId,
          sessionId: effSessionId,
          treeId: effTreeId,
        });
        res = {
          packet: concatBytes(errHdr, encodeSmb2ErrorBody()),
          status: failed,
          sessionId: effSessionId,
          treeId: effTreeId,
          fileId: effFileId,
        };
      } else {
        res = await this.#dispatchSingle(req.hdr, req.slice, {
          isRelated: isRelated && i > 0,
          sessionId: effSessionId,
          treeId: effTreeId,
          compoundFileId: effFileId,
          credits,
        });
      }

      compoundSessionId = res.sessionId;
      compoundTreeId = res.treeId;
      if (res.fileId) compoundFileId = res.fileId;
      prevFailedStatus =
        res.status === NTSTATUS.SUCCESS || res.status === NTSTATUS.MORE_PROCESSING_REQUIRED
          ? null
          : res.status;

      if (!res.packet) continue;
      // What makes a session is signed too, with the key that comes of it.
      const signs =
        sealedAs === null &&
        ((req.hdr.flags & SMB2_FLAG.SIGNED) !== 0 || req.hdr.command === SMB2_CMD.SESSION_SETUP);
      const keys = this.#sessions.get(res.sessionId)?.keys ?? keysBefore;
      responses.push({ packet: res.packet, signing: (signs && keys?.signing) || null });
    }

    if (responses.length === 0) return null;

    // [MS-SMB2] §3.3.5.2.7.2:
    // "When all operations are complete, the responses SHOULD be compounded
    // into a single response to return to the client. If the responses are
    // compounded, the server MUST set SMB2_FLAGS_RELATED_OPERATIONS in the
    // Flags field of the SMB2 header of all responses except the first one."
    const aligned: Uint8Array[] = [];
    for (let i = 0; i < responses.length; i++) {
      const response = responses[i];
      if (!response) continue;
      const { packet: pkt, signing } = response;
      const isLast = i === responses.length - 1;
      const paddedLen = isLast ? pkt.length : align8(pkt.length);
      const copy = new Uint8Array(paddedLen);
      copy.set(pkt, 0);
      const dv = new DataView(copy.buffer);
      if (!isLast) dv.setUint32(20, paddedLen, true); // NextCommand
      if (signing) {
        dv.setUint32(16, (dv.getUint32(16, true) | SMB2_FLAG.SIGNED) >>> 0, true);
        copy.set(await computeSmb2Signature(this.#dialect, signing, copy), 48);
      }
      aligned.push(copy);
    }
    return concatBytes(...aligned);
  }

  /** Clean up all handles and sessions when the TCP connection closes. */
  async close(abortWrites = true): Promise<void> {
    for (const open of this.#opens.values()) {
      if (open.hostHandleId !== null) {
        await this.#backend.closeHandle(open.hostHandleId, abortWrites).catch(() => {});
      }
    }
    this.#opens.clear();
    this.#trees.clear();
    for (const s of this.#sessions.values()) {
      await this.#backend.closeSession(s.key, abortWrites).catch(() => {});
    }
    this.#sessions.clear();
  }

  /** How many messages more a client is granted with an answer. */
  #credits(header: Smb2Header): number {
    if (!this.#door)
      return Math.max(1, header.creditCharge, Math.min(header.creditRequest, GUEST_CREDITS));
    if (header.command === SMB2_CMD.CANCEL) return 0;
    const wanted = header.command === SMB2_CMD.NEGOTIATE ? 1 : Math.max(1, header.creditRequest);
    const granted = Math.min(wanted, CREDITS - this.#numbers.size);
    this.#grant(granted);
    return granted;
  }

  async #dispatchSingle(
    hdr: Smb2Header,
    packet: Uint8Array,
    ctx: {
      readonly isRelated: boolean;
      readonly sessionId: bigint;
      readonly treeId: number;
      readonly compoundFileId: Smb2FileId | null;
      readonly credits: number;
    },
  ): Promise<{
    packet: Uint8Array | null;
    status: number;
    sessionId: bigint;
    treeId: number;
    fileId: Smb2FileId | null;
  }> {
    const body = packet.subarray(SMB2_HEADER_SIZE);
    const baseFlags =
      SMB2_FLAG.SERVER_TO_REDIR | (ctx.isRelated ? SMB2_FLAG.RELATED_OPERATIONS : 0);
    const { credits } = ctx;

    const makeReply = (
      status: number,
      respBody: Uint8Array,
      sessionId = ctx.sessionId,
      treeId = ctx.treeId,
      fileId: Smb2FileId | null = ctx.compoundFileId,
    ) => {
      const rHdr = encodeSmb2Header({
        creditCharge: hdr.creditCharge,
        status,
        command: hdr.command,
        creditResponse: credits,
        flags: baseFlags,
        messageId: hdr.messageId,
        treeId,
        sessionId,
      });
      return { packet: concatBytes(rHdr, respBody), status, sessionId, treeId, fileId };
    };

    try {
      switch (hdr.command) {
        case SMB2_CMD.NEGOTIATE:
          return await this.#handleNegotiate(hdr, packet, body);

        case SMB2_CMD.SESSION_SETUP:
          return await this.#handleSessionSetup(hdr, packet, body, baseFlags, credits);

        case SMB2_CMD.LOGOFF: {
          const sess = this.#sessions.get(ctx.sessionId);
          if (sess) {
            for (const [fid, open] of this.#opens) {
              if (open.sessionId !== sess.id) continue;
              if (open.hostHandleId !== null) {
                await this.#backend.closeHandle(open.hostHandleId, false).catch(() => {});
              }
              this.#opens.delete(fid);
            }
            for (const [tid, t] of this.#trees) {
              if (t.sessionId === sess.id) this.#trees.delete(tid);
            }
            this.#sessions.delete(sess.id);
            await this.#backend.closeSession(sess.key, false);
          }
          const resp = new Uint8Array(4);
          new DataView(resp.buffer).setUint16(0, 4, true);
          return makeReply(NTSTATUS.SUCCESS, resp);
        }

        case SMB2_CMD.TREE_CONNECT:
          return await this.#handleTreeConnect(hdr, packet, body, ctx.sessionId, makeReply);

        case SMB2_CMD.TREE_DISCONNECT: {
          const tree = this.#trees.get(ctx.treeId);
          if (!tree || tree.sessionId !== ctx.sessionId) {
            return makeReply(NTSTATUS.NETWORK_NAME_DELETED, encodeSmb2ErrorBody());
          }
          for (const [fid, open] of this.#opens) {
            if (open.treeId !== tree.id) continue;
            if (open.hostHandleId !== null) {
              await this.#backend.closeHandle(open.hostHandleId, false).catch(() => {});
            }
            this.#opens.delete(fid);
          }
          this.#trees.delete(tree.id);
          const resp = new Uint8Array(4);
          new DataView(resp.buffer).setUint16(0, 4, true);
          return makeReply(NTSTATUS.SUCCESS, resp);
        }

        case SMB2_CMD.CREATE:
          return await this.#handleCreate(packet, body, ctx.sessionId, ctx.treeId, makeReply);

        case SMB2_CMD.CLOSE:
          return await this.#handleClose(body, ctx.compoundFileId, makeReply);

        case SMB2_CMD.FLUSH: {
          // [MS-SMB2] 2.2.17: StructureSize 24, two reserved fields, FileId at 8.
          if (body.length < 24) {
            throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "truncated flush");
          }
          const open = this.#resolveOpen(
            new DataView(body.buffer, body.byteOffset),
            8,
            ctx.compoundFileId,
          );
          if (open.hostHandleId !== null) await this.#backend.flush(open.hostHandleId);
          const resp = new Uint8Array(4);
          new DataView(resp.buffer).setUint16(0, 4, true);
          return makeReply(NTSTATUS.SUCCESS, resp);
        }

        case SMB2_CMD.READ:
          return await this.#handleRead(body, ctx.compoundFileId, makeReply);

        case SMB2_CMD.WRITE:
          return await this.#handleWrite(packet, body, ctx.compoundFileId, makeReply);

        case SMB2_CMD.IOCTL:
          return await this.#handleIoctl(packet, body, ctx.treeId, ctx.compoundFileId, makeReply);

        case SMB2_CMD.QUERY_DIRECTORY:
          return await this.#handleQueryDirectory(packet, body, ctx.compoundFileId, makeReply);

        case SMB2_CMD.QUERY_INFO:
          return await this.#handleQueryInfo(body, ctx.treeId, ctx.compoundFileId, makeReply);

        case SMB2_CMD.SET_INFO:
          return await this.#handleSetInfo(packet, body, ctx.compoundFileId, makeReply);

        case SMB2_CMD.ECHO: {
          const resp = new Uint8Array(4);
          new DataView(resp.buffer).setUint16(0, 4, true);
          return makeReply(NTSTATUS.SUCCESS, resp);
        }

        case SMB2_CMD.LOCK: {
          await this.#lock(body, ctx.compoundFileId);
          const resp = new Uint8Array(4);
          new DataView(resp.buffer).setUint16(0, 4, true);
          return makeReply(NTSTATUS.SUCCESS, resp);
        }

        case SMB2_CMD.CANCEL:
          // [MS-SMB2] §3.3.5.16: "The server MUST NOT send a response for an SMB2 CANCEL Request."
          return {
            packet: null,
            status: NTSTATUS.SUCCESS,
            sessionId: ctx.sessionId,
            treeId: ctx.treeId,
            fileId: ctx.compoundFileId,
          };

        case SMB2_CMD.CHANGE_NOTIFY:
          return makeReply(NTSTATUS.NOT_SUPPORTED, encodeSmb2ErrorBody());

        default:
          return makeReply(NTSTATUS.NOT_SUPPORTED, encodeSmb2ErrorBody());
      }
    } catch (err) {
      const status = err instanceof SmbStatusError ? err.status : NTSTATUS.UNSUCCESSFUL;
      return makeReply(status, encodeSmb2ErrorBody());
    }
  }

  /**
   * [MS-SMB2] Section 3.3.5.4 Receiving an SMB2 NEGOTIATE Request:
   * Select the highest common dialect among { 0x0311, 0x0302, 0x0300, 0x0210, 0x0202 }.
   */
  async #handleNegotiate(
    hdr: Smb2Header,
    packet: Uint8Array,
    body: Uint8Array,
  ): Promise<{
    packet: Uint8Array;
    status: number;
    sessionId: bigint;
    treeId: number;
    fileId: Smb2FileId | null;
  }> {
    if (body.length < 36) {
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "truncated negotiate");
    }
    // How a connection speaks is not changed under who is in already.
    if (this.#sessions.size) {
      this.isOver = true;
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "negotiated already");
    }
    const dv = new DataView(body.buffer, body.byteOffset, body.byteLength);
    const dialectCount = dv.getUint16(2, true);
    if (dialectCount === 0 || 36 + dialectCount * 2 > body.length) {
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "invalid dialect count");
    }
    const offered = new Set<number>();
    for (let i = 0; i < dialectCount; i++) {
      offered.add(dv.getUint16(36 + i * 2, true));
    }

    const chosen = bestDialect(offered);
    if (chosen === 0) {
      throw new SmbStatusError(NTSTATUS.NOT_SUPPORTED, "no common SMB2 dialect");
    }

    this.#dialect = chosen;
    this.#said = concatBytes(body.subarray(8, 28), body.subarray(4, 6));
    this.#capabilities = chosen >= SMB2_DIALECT.V210 ? SMB2_GLOBAL_CAP.LARGE_MTU : 0;

    this.#sealing =
      this.#door !== null &&
      chosen === SMB2_DIALECT.V311 &&
      ciphersIn(packet, dv.getUint32(28, true), dv.getUint16(32, true)).includes(
        SMB3_CIPHER_AES128_GCM,
      );

    const resp = this.#buildNegotiateResponse({
      messageId: hdr.messageId,
      dialect: chosen,
      capabilities: this.#capabilities,
      includePreauthContext: chosen === SMB2_DIALECT.V311,
    });

    this.#preauth =
      chosen === SMB2_DIALECT.V311
        ? await preauthNext(await preauthNext(PREAUTH_START, packet), resp)
        : null;
    return { packet: resp, status: NTSTATUS.SUCCESS, sessionId: 0n, treeId: 0, fileId: null };
  }

  #buildNegotiateResponse(opts: {
    readonly messageId: bigint;
    readonly dialect: number;
    readonly capabilities: number;
    readonly includePreauthContext: boolean;
  }): Uint8Array {
    const secBuf = encodeSpnegoServerInit();
    const secOff = SMB2_HEADER_SIZE + 64;
    let ctxBytes: Uint8Array = new Uint8Array(0);
    let ctxOff = 0;
    let ctxCount = 0;
    let padLen = 0;

    if (opts.includePreauthContext) {
      const afterSec = secOff + secBuf.length;
      ctxOff = align8(afterSec);
      padLen = ctxOff - afterSec;
      const salt = new Uint8Array(32);
      crypto.getRandomValues(salt);
      const data = new Uint8Array(4 + 2 + 32);
      const ddv = new DataView(data.buffer);
      ddv.setUint16(0, 1, true); // HashAlgorithmCount = 1
      ddv.setUint16(2, 32, true); // SaltLength = 32
      ddv.setUint16(4, SMB2_HASH_SHA512, true);
      data.set(salt, 6);
      ctxBytes = encodeNegotiateContext(SMB2_NEG_CTX.PREAUTH_INTEGRITY_CAPABILITIES, data);
      ctxCount = 1;
      if (this.#sealing) {
        ctxBytes = withCiphers(ctxBytes, [SMB3_CIPHER_AES128_GCM]);
        ctxCount = 2;
      }
    }

    const body = new Uint8Array(64 + secBuf.length + padLen + ctxBytes.length);
    const dv = new DataView(body.buffer);
    dv.setUint16(0, 65, true); // StructureSize
    dv.setUint16(2, this.#securityMode, true);
    dv.setUint16(4, opts.dialect, true);
    dv.setUint16(6, ctxCount, true); // NegotiateContextCount / Reserved
    body.set(this.#backend.serverGuid.subarray(0, 16), 8);
    dv.setUint32(24, opts.capabilities, true);
    dv.setUint32(28, this.#maxIo, true); // MaxTransactSize
    dv.setUint32(32, this.#maxIo, true); // MaxReadSize
    dv.setUint32(36, this.#maxIo, true); // MaxWriteSize
    writeU64Le(dv, 40, msToFiletime(Date.now())); // SystemTime
    writeU64Le(dv, 48, 0n); // ServerStartTime
    dv.setUint16(56, secOff, true);
    dv.setUint16(58, secBuf.length, true);
    dv.setUint32(60, ctxOff, true); // NegotiateContextOffset / Reserved2
    body.set(secBuf, 64);
    if (ctxBytes.length > 0) body.set(ctxBytes, 64 + secBuf.length + padLen);

    const hdr = encodeSmb2Header({
      command: SMB2_CMD.NEGOTIATE,
      status: NTSTATUS.SUCCESS,
      creditResponse: 1,
      flags: SMB2_FLAG.SERVER_TO_REDIR,
      messageId: opts.messageId,
    });
    return concatBytes(hdr, body);
  }

  /**
   * [MS-SMB2] Section 3.3.5.5 Receiving an SMB2 SESSION_SETUP Request: NTLM's
   * three messages, in SPNEGO or not. With a door the third must prove that the
   * client knows a user's password; without one whoever comes is a guest.
   */
  async #handleSessionSetup(
    hdr: Smb2Header,
    packet: Uint8Array,
    body: Uint8Array,
    baseFlags: number,
    credits: number,
  ): Promise<{
    packet: Uint8Array;
    status: number;
    sessionId: bigint;
    treeId: number;
    fileId: Smb2FileId | null;
  }> {
    if (this.isOver) throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "refused too often");
    if (body.length < 24) {
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "truncated session setup");
    }
    const dv = new DataView(body.buffer, body.byteOffset);
    const secOff = dv.getUint16(12, true);
    const secLen = dv.getUint16(14, true);
    const secToken =
      secLen > 0 && secOff + secLen <= packet.length
        ? packet.subarray(secOff, secOff + secLen)
        : new Uint8Array(0);

    let session = hdr.sessionId !== 0n ? this.#sessions.get(hdr.sessionId) : undefined;
    if (!session) {
      const pending = Array.from(this.#sessions.values()).filter((each) => !each.authenticated);
      if (this.#door && pending.length >= MOST_PENDING)
        throw new SmbStatusError(NTSTATUS.INSUFFICIENT_RESOURCES, "too many begin at once");
      const id = this.#nextSessionId++;
      session = {
        id,
        key: `${this.#connId}:${String(id)}`,
        authenticated: false,
        isGuest: true,
        isAnonymous: false,
        serverChallenge: new Uint8Array(8),
        preauth: this.#preauth,
        offered: null,
        mechList: null,
        keys: null,
      };
      this.#sessions.set(id, session);
    }
    const made = session;
    if (made.preauth) made.preauth = await preauthNext(made.preauth, packet);

    const unwrapped = unwrapSpnegoOrRawNtlm(secToken);
    const ntlmMsg = unwrapped.ntlm ? parseNtlmMessage(unwrapped.ntlm) : null;
    if (unwrapped.mechList) made.mechList = unwrapped.mechList;

    const reply = (status: number, sessionFlags: number, token: Uint8Array) => ({
      packet: concatBytes(
        encodeSmb2Header({
          command: SMB2_CMD.SESSION_SETUP,
          status,
          creditResponse: credits,
          flags: baseFlags,
          messageId: hdr.messageId,
          sessionId: made.id,
        }),
        encodeSessionSetupRespBody(sessionFlags, token),
      ),
      status,
      sessionId: made.id,
      treeId: 0,
      fileId: null,
    });
    /** Asks for the next message. */
    const more = async (responseToken?: Uint8Array) => {
      const answer = reply(
        NTSTATUS.MORE_PROCESSING_REQUIRED,
        0,
        unwrapped.wrappedInSpnego || !responseToken
          ? encodeSpnegoNegTokenResp({
              negState: SPNEGO_STATE.ACCEPT_INCOMPLETE,
              supportedMech: OID_NTLMSSP,
              responseToken,
            })
          : responseToken,
      );
      if (made.preauth) made.preauth = await preauthNext(made.preauth, answer.packet);
      return answer;
    };

    if (unwrapped.ntlm && ntlmMsg?.type === 1) {
      made.serverChallenge = crypto.getRandomValues(new Uint8Array(8));
      const challenge = buildNtlmChallenge({
        serverName: this.#calledServerName ?? this.#backend.serverName,
        domainName: this.#backend.workgroup,
        serverChallenge: made.serverChallenge,
        clientFlags: ntlmMsg.flags,
        timestamp: msToFiletime(Date.now()),
        keyExchange: this.#door !== null,
      });
      made.offered = { negotiate: unwrapped.ntlm.slice(), challenge };
      return more(challenge);
    }

    const accepted = (mechListMic?: Uint8Array) =>
      unwrapped.wrappedInSpnego
        ? encodeSpnegoNegTokenResp({ negState: SPNEGO_STATE.ACCEPT_COMPLETED, mechListMic })
        : new Uint8Array(0);

    if (this.#door) {
      // It began with another mechanism than NTLM: that is all we speak.
      if (!unwrapped.ntlm && unwrapped.mechList) return more();
      const offered = made.offered;
      made.offered = null;
      const ntHash = ntlmMsg?.type === 3 ? this.#door.passwordOf(ntlmMsg.user) : null;
      const sessionKey =
        offered && ntHash && unwrapped.ntlm
          ? checkNtlmAuthenticate({
              ...offered,
              authenticate: unwrapped.ntlm,
              serverChallenge: made.serverChallenge,
              ntHash,
            })
          : null;
      const sign = (side: "client" | "server") =>
        sessionKey && ntlmMsg && made.mechList
          ? ntlmFirstSignature(side, sessionKey, ntlmMsg.flags, made.mechList)
          : null;
      const { mechListMic } = unwrapped;
      const theirs = mechListMic && sign("client");
      if (!sessionKey || (mechListMic && (!theirs || !constantTimeEqual(theirs, mechListMic)))) {
        this.#sessions.delete(made.id);
        if (++this.#refusals >= MOST_REFUSALS) this.isOver = true;
        await this.#door.refused();
        return reply(NTSTATUS.LOGON_FAILURE, 0, new Uint8Array(0));
      }
      // Who says again who they are goes on with the keys they have.
      if (!made.keys) {
        const keys = await smb3Keys(this.#dialect, sessionKey, made.preauth ?? PREAUTH_START);
        made.keys = {
          signing: keys.signing,
          sealed: this.#sealing
            ? { open: smb3Opener(keys.fromClient), seal: smb3Sealer(keys.fromServer, made.id) }
            : null,
        };
      }
      made.preauth = null;
      made.authenticated = true;
      made.isGuest = false;
      return reply(
        NTSTATUS.SUCCESS,
        this.#sealing ? SMB2_SESSION_FLAG.ENCRYPT_DATA : 0,
        accepted((mechListMic && sign("server")) ?? undefined),
      );
    }

    // Type 3 (or empty/direct guest setup): accept as guest/anonymous.
    // Note: Guest/Anonymous sessions do not require SMB signing per [MS-SMB2] §3.3.5.5.3.
    const isAnon = ntlmMsg?.type === 3 ? ntlmMsg.isAnonymous : secToken.length === 0;
    made.authenticated = true;
    made.isAnonymous = isAnon;
    made.isGuest = !isAnon;
    return reply(
      NTSTATUS.SUCCESS,
      isAnon ? SMB2_SESSION_FLAG.IS_NULL : SMB2_SESSION_FLAG.IS_GUEST,
      accepted(),
    );
  }

  async #handleTreeConnect(
    _hdr: Smb2Header,
    packet: Uint8Array,
    body: Uint8Array,
    sessionId: bigint,
    makeReply: (
      status: number,
      respBody: Uint8Array,
      sessionId?: bigint,
      treeId?: number,
      fileId?: Smb2FileId | null,
    ) => {
      packet: Uint8Array;
      status: number;
      sessionId: bigint;
      treeId: number;
      fileId: Smb2FileId | null;
    },
  ) {
    const sess = this.#sessions.get(sessionId);
    if (!sess || !sess.authenticated) {
      throw new SmbStatusError(NTSTATUS.USER_SESSION_DELETED, "no active session");
    }
    if (body.length < 8) {
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "truncated tree connect");
    }
    const dv = new DataView(body.buffer, body.byteOffset);
    const pathOff = dv.getUint16(4, true);
    const pathLen = dv.getUint16(6, true);
    if (pathOff + pathLen > packet.length) {
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "bad path offset");
    }
    const rawPath = decodeUtf16Le(packet.subarray(pathOff, pathOff + pathLen));
    const parsed = parseUncSharePath(rawPath);
    if (!parsed) {
      throw new SmbStatusError(NTSTATUS.BAD_NETWORK_NAME, `invalid UNC ${rawPath}`);
    }
    const targetServer = parsed.server || this.#calledServerName;
    const isIpc = parsed.share.toUpperCase() === "IPC$";

    let readOnly = true;
    let shareName = parsed.share;
    if (!isIpc) {
      const found = await this.#backend.findShare(targetServer, parsed.share);
      if (!found) {
        throw new SmbStatusError(NTSTATUS.BAD_NETWORK_NAME, `unknown share ${parsed.share}`);
      }
      readOnly = found.readOnly;
      shareName = found.name;
    }

    const treeId = this.#nextTreeId++;
    this.#trees.set(treeId, {
      id: treeId,
      sessionId,
      serverName: targetServer,
      shareName,
      isIpc,
      readOnly,
    });

    const resp = new Uint8Array(16);
    const rdv = new DataView(resp.buffer);
    rdv.setUint16(0, 16, true); // StructureSize
    resp[2] = isIpc ? SMB2_SHARE_TYPE.PIPE : SMB2_SHARE_TYPE.DISK;
    resp[3] = 0; // Reserved
    rdv.setUint32(4, SMB2_SHAREFLAG.NO_CACHING, true);
    rdv.setUint32(8, 0, true); // Capabilities
    rdv.setUint32(12, isIpc || !readOnly ? 0x001f01ff : 0x001200a9, true); // MaximalAccess
    return makeReply(NTSTATUS.SUCCESS, resp, sessionId, treeId);
  }

  async #handleCreate(
    packet: Uint8Array,
    body: Uint8Array,
    sessionId: bigint,
    treeId: number,
    makeReply: (
      status: number,
      respBody: Uint8Array,
      sessionId?: bigint,
      treeId?: number,
      fileId?: Smb2FileId | null,
    ) => {
      packet: Uint8Array;
      status: number;
      sessionId: bigint;
      treeId: number;
      fileId: Smb2FileId | null;
    },
  ) {
    const sess = this.#sessions.get(sessionId);
    const tree = this.#trees.get(treeId);
    if (!sess || !sess.authenticated) {
      throw new SmbStatusError(NTSTATUS.USER_SESSION_DELETED, "no session");
    }
    if (!tree || tree.sessionId !== sessionId) {
      throw new SmbStatusError(NTSTATUS.NETWORK_NAME_DELETED, "no tree");
    }
    if (body.length < 56) {
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "truncated create");
    }
    const dv = new DataView(body.buffer, body.byteOffset);
    const desiredAccess = dv.getUint32(24, true);
    const shareAccess = dv.getUint32(32, true);
    const createDisposition = dv.getUint32(36, true);
    const createOptions = dv.getUint32(40, true);
    const nameOff = dv.getUint16(44, true);
    const nameLen = dv.getUint16(46, true);
    const relName =
      nameLen > 0 && nameOff + nameLen <= packet.length
        ? decodeUtf16Le(packet.subarray(nameOff, nameOff + nameLen))
        : "";

    if (tree.isIpc) {
      const pipe = relName.replace(/^\\+/, "").toLowerCase();
      if (pipe !== "srvsvc" && pipe !== "wkssvc") {
        throw new SmbStatusError(NTSTATUS.OBJECT_NAME_NOT_FOUND, `unsupported pipe ${pipe}`);
      }
      const idNum = this.#nextFileId++;
      const fileId: Smb2FileId = { persistent: idNum, volatile: idNum };
      this.#opens.set(idNum, {
        fileId,
        treeId,
        sessionId,
        relName: pipe,
        isPipe: true,
        pipeName: pipe,
        hostHandleId: null,
        desiredAccess,
        deletePending: false,
        dirQueriedOnce: false,
        dirLeft: [],
        pipeOutQueue: [],
      });
      const resp = encodeCreateResponseBody({
        createAction: CREATE_ACTION.OPENED,
        stat: {
          name: pipe,
          isDir: false,
          size: 0,
          allocationSize: 0,
          attributes: FILE_ATTR.NORMAL,
          createdMs: Date.now(),
          modifiedMs: Date.now(),
          indexNumber: idNum,
        },
        fileId,
      });
      return makeReply(NTSTATUS.SUCCESS, resp, sessionId, treeId, fileId);
    }

    const opened = await this.#backend.open({
      ownerSession: sess.key,
      serverName: tree.serverName,
      shareName: tree.shareName,
      relativePath: relName,
      desiredAccess,
      createDisposition,
      createOptions,
      shareAccess,
    });

    const idNum = this.#nextFileId++;
    const fileId: Smb2FileId = { persistent: idNum, volatile: idNum };
    this.#opens.set(idNum, {
      fileId,
      treeId,
      sessionId,
      relName,
      isPipe: false,
      pipeName: "",
      hostHandleId: opened.handleId,
      desiredAccess,
      deletePending: (createOptions & CREATE_OPT.DELETE_ON_CLOSE) !== 0,
      dirQueriedOnce: false,
      dirLeft: [],
      pipeOutQueue: [],
    });

    const resp = encodeCreateResponseBody({
      createAction: opened.createAction,
      stat: opened.stat,
      fileId,
    });
    return makeReply(NTSTATUS.SUCCESS, resp, sessionId, treeId, fileId);
  }

  #resolveOpen(dv: DataView, fileIdOffset: number, compoundFileId: Smb2FileId | null): Smb2Open {
    const reqId = readFileId(dv, fileIdOffset);
    const effective = isCompoundFileId(reqId) && compoundFileId ? compoundFileId : reqId;
    const open = this.#opens.get(effective.volatile);
    if (!open) {
      throw new SmbStatusError(NTSTATUS.FILE_CLOSED, "unknown FileId");
    }
    return open;
  }

  /** [MS-SMB2] §2.2.26: parts of 24 bytes each, all for one open file. Who asks
   *  to wait for a lock hears that it is taken: nothing here waits. */
  async #lock(body: Uint8Array, compoundFileId: Smb2FileId | null): Promise<void> {
    if (!this.#backend.lock) return;
    const dv = new DataView(body.buffer, body.byteOffset, body.byteLength);
    const count = body.length < 48 ? 0 : dv.getUint16(2, true);
    if (!count || 24 + count * 24 > body.length)
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "bad lock request");
    const open = this.#resolveOpen(dv, 8, compoundFileId);
    if (open.hostHandleId === null) return;
    const parts = Array.from({ length: count }, (_, i): SmbLock => {
      const at = 24 + i * 24;
      const flags = dv.getUint32(at + 16, true);
      return {
        from: Number(dv.getBigUint64(at, true)),
        length: Number(dv.getBigUint64(at + 8, true)),
        kind: flags & 4 ? "unlock" : flags & 2 ? "exclusive" : "shared",
      };
    });
    await this.#backend.lock(open.hostHandleId, parts);
  }

  async #handleClose(
    body: Uint8Array,
    compoundFileId: Smb2FileId | null,
    makeReply: (
      status: number,
      respBody: Uint8Array,
    ) => {
      packet: Uint8Array;
      status: number;
      sessionId: bigint;
      treeId: number;
      fileId: Smb2FileId | null;
    },
  ) {
    if (body.length < 24) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "truncated close");
    const dv = new DataView(body.buffer, body.byteOffset);
    const flags = dv.getUint16(2, true);
    const open = this.#resolveOpen(dv, 8, compoundFileId);
    this.#opens.delete(open.fileId.volatile);

    let stat: SmbFileStat | null = null;
    if (!open.isPipe && open.hostHandleId !== null) {
      stat = await this.#backend.closeHandle(open.hostHandleId, false);
    }

    const resp = new Uint8Array(60);
    const rdv = new DataView(resp.buffer);
    rdv.setUint16(0, 60, true); // StructureSize
    if ((flags & SMB2_CLOSE_FLAG.POSTQUERY_ATTRIB) !== 0 && stat) {
      rdv.setUint16(2, SMB2_CLOSE_FLAG.POSTQUERY_ATTRIB, true);
      const c = msToFiletime(stat.createdMs);
      const m = msToFiletime(stat.modifiedMs);
      writeU64Le(rdv, 8, c);
      writeU64Le(rdv, 16, m);
      writeU64Le(rdv, 24, m);
      writeU64Le(rdv, 32, m);
      writeU64Le(rdv, 40, BigInt(stat.allocationSize));
      writeU64Le(rdv, 48, BigInt(stat.size));
      rdv.setUint32(56, stat.attributes >>> 0, true);
    }
    return makeReply(NTSTATUS.SUCCESS, resp);
  }

  async #handleRead(
    body: Uint8Array,
    compoundFileId: Smb2FileId | null,
    makeReply: (
      status: number,
      respBody: Uint8Array,
    ) => {
      packet: Uint8Array;
      status: number;
      sessionId: bigint;
      treeId: number;
      fileId: Smb2FileId | null;
    },
  ) {
    if (body.length < 48) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "truncated read");
    const dv = new DataView(body.buffer, body.byteOffset);
    const length = Math.min(dv.getUint32(4, true), this.#maxIo);
    const offset = Number(dv.getBigUint64(8, true));
    const open = this.#resolveOpen(dv, 16, compoundFileId);

    let data: Uint8Array;
    if (open.isPipe) {
      const next = open.pipeOutQueue.shift();
      data = next ? next.subarray(0, length) : new Uint8Array(0);
    } else if (open.hostHandleId !== null) {
      data = await this.#backend.read(open.hostHandleId, offset, length);
    } else {
      data = new Uint8Array(0);
    }

    // [MS-SMB2] §2.2.20:
    // "If 0 bytes are returned from the underlying object store, the server MUST
    // send a failure response with status equal to STATUS_END_OF_FILE."
    if (data.length === 0) {
      return makeReply(NTSTATUS.END_OF_FILE, encodeSmb2ErrorBody());
    }

    const resp = new Uint8Array(16 + data.length);
    const rdv = new DataView(resp.buffer);
    rdv.setUint16(0, 17, true); // StructureSize
    resp[2] = SMB2_HEADER_SIZE + 16; // DataOffset = 80
    resp[3] = 0; // Reserved
    rdv.setUint32(4, data.length, true); // DataLength
    rdv.setUint32(8, 0, true); // DataRemaining
    rdv.setUint32(12, 0, true); // Reserved2
    resp.set(data, 16);
    return makeReply(NTSTATUS.SUCCESS, resp);
  }

  async #handleWrite(
    packet: Uint8Array,
    body: Uint8Array,
    compoundFileId: Smb2FileId | null,
    makeReply: (
      status: number,
      respBody: Uint8Array,
    ) => {
      packet: Uint8Array;
      status: number;
      sessionId: bigint;
      treeId: number;
      fileId: Smb2FileId | null;
    },
  ) {
    if (body.length < 48) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "truncated write");
    const dv = new DataView(body.buffer, body.byteOffset);
    const dataOff = dv.getUint16(2, true);
    const length = dv.getUint32(4, true);
    const offset = Number(dv.getBigUint64(8, true));
    const open = this.#resolveOpen(dv, 16, compoundFileId);
    if (dataOff + length > packet.length) {
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "write payload out of bounds");
    }
    const payload = packet.subarray(dataOff, dataOff + length);

    let count: number;
    if (open.isPipe) {
      const rpcResp = await this.#execPipeRpc(open, payload);
      if (rpcResp) open.pipeOutQueue.push(rpcResp);
      count = payload.length;
    } else if (open.hostHandleId !== null) {
      count = await this.#backend.write(open.hostHandleId, offset, payload);
    } else {
      throw new SmbStatusError(NTSTATUS.INVALID_HANDLE, "no handle");
    }

    const resp = new Uint8Array(16);
    const rdv = new DataView(resp.buffer);
    rdv.setUint16(0, 17, true); // StructureSize
    rdv.setUint16(2, 0, true); // Reserved
    rdv.setUint32(4, count, true); // Count
    rdv.setUint32(8, 0, true); // Remaining
    return makeReply(NTSTATUS.SUCCESS, resp);
  }

  async #execPipeRpc(open: Smb2Open, pdu: Uint8Array): Promise<Uint8Array | null> {
    const tree = this.#trees.get(open.treeId);
    const defaultServer = tree?.serverName ?? this.#calledServerName ?? this.#backend.serverName;
    // Pre-fetch shares for default server and allow synchronous lookup inside handleSrvsvcPdu.
    // Note: if the client passes a specific ServerUnc in NetrShareEnum, fetch that too.
    const defaultShares = await this.#backend.listShares(defaultServer);
    const cache = new Map<string, readonly RpcShareInfo[]>();
    cache.set(defaultServer.toUpperCase(), defaultShares);

    // Peek if the PDU might carry a different ServerUnc (for peer gateway) by also loading local.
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
        serverType: 0x00001003, // SV_TYPE_WORKSTATION | SV_TYPE_SERVER | SV_TYPE_NT
        comment: this.#backend.comment,
      }),
    });
  }

  async #handleIoctl(
    packet: Uint8Array,
    body: Uint8Array,
    treeId: number,
    compoundFileId: Smb2FileId | null,
    makeReply: (
      status: number,
      respBody: Uint8Array,
    ) => {
      packet: Uint8Array;
      status: number;
      sessionId: bigint;
      treeId: number;
      fileId: Smb2FileId | null;
    },
  ) {
    if (body.length < 56) throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "truncated ioctl");
    const dv = new DataView(body.buffer, body.byteOffset);
    const ctlCode = dv.getUint32(4, true);
    const reqFileId = readFileId(dv, 8);
    const inOff = dv.getUint32(24, true);
    const inCount = dv.getUint32(28, true);
    const input =
      inCount > 0 && inOff + inCount <= packet.length
        ? packet.subarray(inOff, inOff + inCount)
        : new Uint8Array(0);

    if (ctlCode === FSCTL.VALIDATE_NEGOTIATE_INFO) {
      // [MS-SMB2] §2.2.32.6 VALIDATE_NEGOTIATE_INFO Response (24 bytes):
      // Capabilities (4), Guid (16), SecurityMode (2), Dialect (2).
      // §3.3.5.15.12: the client says again, signed, what it offered at first. If
      // that is not what came here, somebody in between changed it.
      const again = new DataView(input.buffer, input.byteOffset, input.length);
      const count = input.length >= 24 ? again.getUint16(22, true) : 0;
      const offered = new Set<number>();
      for (let i = 0; i < count && 26 + i * 2 <= input.length; i++)
        offered.add(again.getUint16(24 + i * 2, true));
      const said = this.#said;
      if (
        !said ||
        bestDialect(offered) !== this.#dialect ||
        !said.every((byte, i) => byte === input[i])
      ) {
        this.isOver = true;
        throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "not how it began");
      }
      const out = new Uint8Array(24);
      const odv = new DataView(out.buffer);
      odv.setUint32(0, this.#capabilities, true);
      out.set(this.#backend.serverGuid.subarray(0, 16), 4);
      odv.setUint16(20, this.#securityMode, true);
      odv.setUint16(22, this.#dialect, true);
      return makeReply(NTSTATUS.SUCCESS, encodeIoctlResponseBody(ctlCode, reqFileId, out));
    }

    if (ctlCode === FSCTL.PIPE_TRANSCEIVE) {
      const open = this.#resolveOpen(dv, 8, compoundFileId);
      if (!open.isPipe) {
        throw new SmbStatusError(NTSTATUS.INVALID_DEVICE_REQUEST, "not a pipe");
      }
      const out = (await this.#execPipeRpc(open, input)) ?? new Uint8Array(0);
      return makeReply(NTSTATUS.SUCCESS, encodeIoctlResponseBody(ctlCode, open.fileId, out));
    }

    if (ctlCode === FSCTL.DFS_GET_REFERRALS || ctlCode === FSCTL.GET_REPARSE_POINT) {
      void treeId;
      return makeReply(NTSTATUS.FS_DRIVER_REQUIRED, encodeSmb2ErrorBody());
    }

    return makeReply(NTSTATUS.NOT_SUPPORTED, encodeSmb2ErrorBody());
  }

  async #handleQueryDirectory(
    packet: Uint8Array,
    body: Uint8Array,
    compoundFileId: Smb2FileId | null,
    makeReply: (
      status: number,
      respBody: Uint8Array,
    ) => {
      packet: Uint8Array;
      status: number;
      sessionId: bigint;
      treeId: number;
      fileId: Smb2FileId | null;
    },
  ) {
    if (body.length < 32) {
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "truncated query_dir");
    }
    const dv = new DataView(body.buffer, body.byteOffset);
    const infoClass = u8(body, 2);
    const flags = u8(body, 3);
    const open = this.#resolveOpen(dv, 8, compoundFileId);
    if (open.isPipe || open.hostHandleId === null) {
      throw new SmbStatusError(NTSTATUS.NOT_A_DIRECTORY, "pipe is not a directory");
    }
    const nameOff = dv.getUint16(24, true);
    const nameLen = dv.getUint16(26, true);
    const maxOut = Math.min(dv.getUint32(28, true), this.#maxIo);
    const pattern =
      nameLen > 0 && nameOff + nameLen <= packet.length
        ? decodeUtf16Le(packet.subarray(nameOff, nameOff + nameLen))
        : "*";

    const restart =
      (flags & (SMB2_QUERY_DIR_FLAG.RESTART_SCANS | SMB2_QUERY_DIR_FLAG.REOPEN)) !== 0;
    const single = (flags & SMB2_QUERY_DIR_FLAG.RETURN_SINGLE_ENTRY) !== 0;

    if (restart) open.dirLeft = [];
    const entries = open.dirLeft.length
      ? open.dirLeft
      : await this.#backend.queryDirectory(open.hostHandleId, pattern, { restart, single });
    if (entries.length === 0) {
      const status =
        !open.dirQueriedOnce || restart ? NTSTATUS.NO_SUCH_FILE : NTSTATUS.NO_MORE_FILES;
      open.dirQueriedOnce = true;
      return makeReply(status, encodeSmb2ErrorBody());
    }
    open.dirQueriedOnce = true;

    const shown = single ? entries.slice(0, 1) : entries;
    const { buffer, count } = encodeDirectoryEntries(infoClass, shown, maxOut);
    open.dirLeft = entries.slice(count);
    if (buffer.length === 0) {
      return makeReply(NTSTATUS.INFO_LENGTH_MISMATCH, encodeSmb2ErrorBody());
    }

    const resp = new Uint8Array(8 + buffer.length);
    const rdv = new DataView(resp.buffer);
    rdv.setUint16(0, 9, true); // StructureSize
    rdv.setUint16(2, SMB2_HEADER_SIZE + 8, true); // OutputBufferOffset
    rdv.setUint32(4, buffer.length, true); // OutputBufferLength
    resp.set(buffer, 8);
    return makeReply(NTSTATUS.SUCCESS, resp);
  }

  async #handleQueryInfo(
    body: Uint8Array,
    treeId: number,
    compoundFileId: Smb2FileId | null,
    makeReply: (
      status: number,
      respBody: Uint8Array,
    ) => {
      packet: Uint8Array;
      status: number;
      sessionId: bigint;
      treeId: number;
      fileId: Smb2FileId | null;
    },
  ) {
    if (body.length < 40) {
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "truncated query_info");
    }
    const dv = new DataView(body.buffer, body.byteOffset);
    const infoType = u8(body, 2);
    const infoClass = u8(body, 3);
    const maxOut = dv.getUint32(4, true);
    const open = this.#resolveOpen(dv, 24, compoundFileId);
    const tree = this.#trees.get(treeId);
    if (!tree) throw new SmbStatusError(NTSTATUS.NETWORK_NAME_DELETED, "no tree");

    let payload: Uint8Array;
    if (infoType === SMB2_INFO_TYPE.SECURITY) {
      payload = encodeMinimalSecurityDescriptor();
    } else if (infoType === SMB2_INFO_TYPE.FILESYSTEM) {
      payload = await this.#encodeFsInfo(tree, infoClass);
    } else if (infoType === SMB2_INFO_TYPE.FILE) {
      if (open.isPipe || open.hostHandleId === null) {
        throw new SmbStatusError(NTSTATUS.INVALID_INFO_CLASS, "pipe file info unsupported");
      }
      const stat = await this.#backend.statHandle(open.hostHandleId);
      payload = this.#encodeFileInfo(open, stat, infoClass);
    } else {
      throw new SmbStatusError(NTSTATUS.NOT_SUPPORTED, `unsupported infoType ${String(infoType)}`);
    }

    let status: number = NTSTATUS.SUCCESS;
    if (payload.length > maxOut) {
      payload = payload.subarray(0, maxOut);
      status = NTSTATUS.BUFFER_OVERFLOW;
    }

    const resp = new Uint8Array(8 + payload.length);
    const rdv = new DataView(resp.buffer);
    rdv.setUint16(0, 9, true); // StructureSize
    rdv.setUint16(2, SMB2_HEADER_SIZE + 8, true); // OutputBufferOffset
    rdv.setUint32(4, payload.length, true); // OutputBufferLength
    resp.set(payload, 8);
    return makeReply(status, resp);
  }

  async #encodeFsInfo(tree: Smb2Tree, infoClass: number): Promise<Uint8Array> {
    switch (infoClass) {
      case FS_INFO_CLASS.VOLUME:
        return encodeFsVolumeInfo(tree.shareName, 0x594f5245); // 'YORE'
      case FS_INFO_CLASS.SIZE: {
        const sp = await this.#backend.fsSpace(tree.serverName, tree.shareName);
        return encodeFsSizeInfo(sp.totalBytes, sp.freeBytes);
      }
      case FS_INFO_CLASS.FULL_SIZE: {
        const sp = await this.#backend.fsSpace(tree.serverName, tree.shareName);
        return encodeFsFullSizeInfo(sp.totalBytes, sp.freeBytes);
      }
      case FS_INFO_CLASS.ATTRIBUTE:
        return encodeFsAttributeInfo(tree.readOnly);
      case FS_INFO_CLASS.DEVICE:
        return encodeFsDeviceInfo(tree.readOnly);
      case FS_INFO_CLASS.OBJECT_ID:
        return new Uint8Array(64);
      default:
        throw new SmbStatusError(
          NTSTATUS.INVALID_INFO_CLASS,
          `unsupported fsInfoClass ${String(infoClass)}`,
        );
    }
  }

  #encodeFileInfo(open: Smb2Open, stat: SmbFileStat, infoClass: number): Uint8Array {
    switch (infoClass) {
      case FILE_INFO_CLASS.BASIC:
        return encodeFileBasicInfo(stat);
      case FILE_INFO_CLASS.STANDARD:
        return encodeFileStandardInfo(stat, open.deletePending);
      case FILE_INFO_CLASS.INTERNAL:
        return encodeFileInternalInfo(stat);
      case FILE_INFO_CLASS.EA:
        return new Uint8Array(4);
      case FILE_INFO_CLASS.ACCESS: {
        const b = new Uint8Array(4);
        new DataView(b.buffer).setUint32(0, open.desiredAccess >>> 0, true);
        return b;
      }
      case FILE_INFO_CLASS.POSITION:
        return new Uint8Array(8);
      case FILE_INFO_CLASS.MODE:
      case FILE_INFO_CLASS.ALIGNMENT:
        return new Uint8Array(4);
      case FILE_INFO_CLASS.NAME:
      case FILE_INFO_CLASS.NORMALIZED_NAME: {
        const nb = encodeUtf16Le(
          open.relName.startsWith("\\") ? open.relName : `\\${open.relName}`,
        );
        const b = new Uint8Array(4 + nb.length);
        new DataView(b.buffer).setUint32(0, nb.length, true);
        b.set(nb, 4);
        return b;
      }
      case FILE_INFO_CLASS.ALL:
        return encodeFileAllInfo(stat, open.relName, open.desiredAccess, open.deletePending);
      case FILE_INFO_CLASS.NETWORK_OPEN:
        return encodeFileNetworkOpenInfo(stat);
      case FILE_INFO_CLASS.ATTRIBUTE_TAG: {
        const b = new Uint8Array(8);
        new DataView(b.buffer).setUint32(0, stat.attributes >>> 0, true);
        return b;
      }
      case FILE_INFO_CLASS.STREAM:
        return encodeFileStreamInfo(stat);
      case FILE_INFO_CLASS.ALTERNATE_NAME:
        // Samba's client goes on without a short name only after this answer.
        throw new SmbStatusError(NTSTATUS.NOT_SUPPORTED, "no file has a short name");
      case FILE_INFO_CLASS.FULL_EA:
        // Linux asks for them at every `ls -l`; another answer is an error there.
        throw new SmbStatusError(NTSTATUS.NO_EAS_ON_FILE, "no file has extended attributes");
      default:
        throw new SmbStatusError(
          NTSTATUS.INVALID_INFO_CLASS,
          `unsupported fileInfoClass ${String(infoClass)}`,
        );
    }
  }

  async #handleSetInfo(
    packet: Uint8Array,
    body: Uint8Array,
    compoundFileId: Smb2FileId | null,
    makeReply: (
      status: number,
      respBody: Uint8Array,
    ) => {
      packet: Uint8Array;
      status: number;
      sessionId: bigint;
      treeId: number;
      fileId: Smb2FileId | null;
    },
  ) {
    if (body.length < 32) {
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "truncated set_info");
    }
    const dv = new DataView(body.buffer, body.byteOffset);
    const infoType = u8(body, 2);
    const infoClass = u8(body, 3);
    const bufLen = dv.getUint32(4, true);
    const bufOff = dv.getUint16(8, true);
    const open = this.#resolveOpen(dv, 16, compoundFileId);
    if (open.isPipe || open.hostHandleId === null) {
      throw new SmbStatusError(NTSTATUS.ACCESS_DENIED, "cannot set_info on pipe");
    }
    if (bufOff + bufLen > packet.length) {
      throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "set_info buffer out of bounds");
    }
    const data = packet.subarray(bufOff, bufOff + bufLen);

    if (infoType !== SMB2_INFO_TYPE.FILE) {
      throw new SmbStatusError(NTSTATUS.NOT_SUPPORTED, "non-file set_info unsupported");
    }

    switch (infoClass) {
      case FILE_INFO_CLASS.BASIC: {
        // [MS-FSCC] §2.4.7: LastWriteTime is at offset 16 (8 bytes).
        // "When setting file attributes, a value of 0 indicates to the server
        // that it MUST NOT change this attribute."
        if (data.length < 40) {
          throw new SmbStatusError(NTSTATUS.INFO_LENGTH_MISMATCH, "short FileBasicInformation");
        }
        const bdv = new DataView(data.buffer, data.byteOffset);
        const lastWrite = bdv.getBigInt64(16, true);
        if (lastWrite > 0n) {
          await this.#backend.setMtime(open.hostHandleId, filetimeToMs(lastWrite));
        }
        break;
      }
      case FILE_INFO_CLASS.END_OF_FILE:
      case FILE_INFO_CLASS.ALLOCATION: {
        if (data.length < 8) {
          throw new SmbStatusError(NTSTATUS.INFO_LENGTH_MISMATCH, "short EOF/Allocation");
        }
        const size = Number(new DataView(data.buffer, data.byteOffset).getBigUint64(0, true));
        if (infoClass === FILE_INFO_CLASS.END_OF_FILE) {
          await this.#backend.setEndOfFile(open.hostHandleId, size);
        }
        break;
      }
      case FILE_INFO_CLASS.DISPOSITION: {
        if (data.length < 1) {
          throw new SmbStatusError(NTSTATUS.INFO_LENGTH_MISMATCH, "short FileDispositionInfo");
        }
        const del = u8(data, 0) !== 0;
        await this.#backend.setDeleteOnClose(open.hostHandleId, del);
        open.deletePending = del;
        break;
      }
      case FILE_INFO_CLASS.RENAME: {
        // [MS-FSCC] §2.4.42.2 FileRenameInformation for SMB2:
        // ReplaceIfExists(1), Reserved(7), RootDirectory(8), FileNameLength(4), FileName
        if (data.length < 20) {
          throw new SmbStatusError(NTSTATUS.INFO_LENGTH_MISMATCH, "short FileRenameInformation");
        }
        const rdv = new DataView(data.buffer, data.byteOffset);
        const replace = u8(data, 0) !== 0;
        const nameLen = rdv.getUint32(16, true);
        if (20 + nameLen > data.length) {
          throw new SmbStatusError(NTSTATUS.INVALID_PARAMETER, "bad rename length");
        }
        const target = decodeUtf16Le(data.subarray(20, 20 + nameLen));
        await this.#backend.rename(open.hostHandleId, target, replace);
        break;
      }
      case FILE_INFO_CLASS.FULL_EA:
        throw new SmbStatusError(NTSTATUS.EAS_NOT_SUPPORTED, "extended attributes are not kept");
      default:
        throw new SmbStatusError(
          NTSTATUS.INVALID_INFO_CLASS,
          `unsupported set_info class ${String(infoClass)}`,
        );
    }

    const resp = new Uint8Array(2);
    new DataView(resp.buffer).setUint16(0, 2, true); // StructureSize = 2 ([MS-SMB2] §2.2.40)
    return makeReply(NTSTATUS.SUCCESS, resp);
  }
}

/** The ciphers one side names ([MS-SMB2] §2.2.3.1.2) in its `count` negotiate
 *  contexts, the first of which is at `at`. */
function ciphersIn(packet: Uint8Array, at: number, count: number): number[] {
  const whole = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  for (let left = count; left > 0 && at + 8 <= packet.length; left--) {
    const length = whole.getUint16(at + 2, true);
    if (at + 8 + length > packet.length) break;
    if (whole.getUint16(at, true) === SMB2_NEG_CTX.ENCRYPTION_CAPABILITIES && length >= 2) {
      const named = Math.min(whole.getUint16(at + 8, true), (length - 2) >> 1);
      return Array.from({ length: named }, (_, i) => whole.getUint16(at + 10 + i * 2, true));
    }
    at += align8(8 + length);
  }
  return [];
}

function encodeSessionSetupRespBody(sessionFlags: number, secBuf: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + secBuf.length);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 9, true); // StructureSize
  dv.setUint16(2, sessionFlags, true);
  dv.setUint16(4, SMB2_HEADER_SIZE + 8, true); // SecurityBufferOffset
  dv.setUint16(6, secBuf.length, true); // SecurityBufferLength
  out.set(secBuf, 8);
  return out;
}

function encodeCreateResponseBody(opts: {
  readonly createAction: number;
  readonly stat: SmbFileStat;
  readonly fileId: Smb2FileId;
}): Uint8Array {
  // [MS-SMB2] §2.2.14: StructureSize = 89, fixed body = 88 bytes + 1 byte Buffer padding (89).
  const out = new Uint8Array(89);
  const dv = new DataView(out.buffer);
  dv.setUint16(0, 89, true); // StructureSize
  out[2] = 0; // OplockLevel = SMB2_OPLOCK_LEVEL_NONE
  out[3] = 0; // Flags
  dv.setUint32(4, opts.createAction >>> 0, true);
  const c = msToFiletime(opts.stat.createdMs);
  const m = msToFiletime(opts.stat.modifiedMs);
  writeU64Le(dv, 8, c); // CreationTime
  writeU64Le(dv, 16, m); // LastAccessTime
  writeU64Le(dv, 24, m); // LastWriteTime
  writeU64Le(dv, 32, m); // ChangeTime
  writeU64Le(dv, 40, BigInt(opts.stat.allocationSize));
  writeU64Le(dv, 48, BigInt(opts.stat.size));
  dv.setUint32(56, opts.stat.attributes >>> 0, true);
  dv.setUint32(60, 0, true); // Reserved2
  writeFileId(dv, 64, opts.fileId);
  dv.setUint32(80, 0, true); // CreateContextsOffset
  dv.setUint32(84, 0, true); // CreateContextsLength
  return out;
}

function encodeIoctlResponseBody(
  ctlCode: number,
  fileId: Smb2FileId,
  output: Uint8Array,
): Uint8Array {
  const outOff = SMB2_HEADER_SIZE + 48;
  const body = new Uint8Array(48 + Math.max(1, output.length));
  const dv = new DataView(body.buffer);
  dv.setUint16(0, 49, true); // StructureSize
  dv.setUint16(2, 0, true); // Reserved
  dv.setUint32(4, ctlCode >>> 0, true);
  writeFileId(dv, 8, fileId);
  dv.setUint32(24, outOff, true); // InputOffset
  dv.setUint32(28, 0, true); // InputCount
  dv.setUint32(32, output.length > 0 ? outOff : 0, true); // OutputOffset
  dv.setUint32(36, output.length, true); // OutputCount
  dv.setUint32(40, 0, true); // Flags
  dv.setUint32(44, 0, true); // Reserved2
  if (output.length > 0) body.set(output, 48);
  return body;
}

/** Re-export useful share/access constants for SMB2 callers. */
export { ACCESS_MASK, CREATE_ACTION, CREATE_DISP, CREATE_OPT, STYPE };
