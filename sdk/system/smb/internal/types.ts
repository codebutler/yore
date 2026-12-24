// Shared SMB1 / SMB2 / SMB3 / FSCC / DTYP / ERREF wire constants and primitives.
// Every constant and conversion carries verbatim excerpts from the corresponding
// Microsoft Open Specifications stored under research/smb-specs/.

/**
 * [MS-ERREF] Section 2.3.1 NTSTATUS Values
 *
 * "The NTSTATUS values are 32-bit unsigned integers."
 */
export const NTSTATUS = {
  /** The operation completed successfully. */
  SUCCESS: 0x00000000,
  /** {Still Busy} The specified I/O request packet (IRP) cannot be disposed of because the I/O operation is not complete. */
  PENDING: 0x00000103,
  /** {Buffer Overflow} The data was too large to fit into the specified buffer. */
  BUFFER_OVERFLOW: 0x80000005,
  /** {No More Files} No more files were found which match the file specification. */
  NO_MORE_FILES: 0x80000006,
  /** {Operation Failed} The requested operation was unsuccessful. */
  UNSUCCESSFUL: 0xc0000001,
  /** A device that is not implemented, or a function that is not implemented. */
  NOT_IMPLEMENTED: 0xc0000002,
  /** An invalid info class was specified. */
  INVALID_INFO_CLASS: 0xc0000003,
  /** The specified information record length does not match the length that is required for the specified information class. */
  INFO_LENGTH_MISMATCH: 0xc0000004,
  /** An invalid HANDLE was specified. */
  INVALID_HANDLE: 0xc0000008,
  /** An invalid parameter was passed to a service or function. */
  INVALID_PARAMETER: 0xc000000d,
  /** {File Not Found} The file %hs does not exist. */
  NO_SUCH_FILE: 0xc000000f,
  /** The specified request is not a valid operation for the target device. */
  INVALID_DEVICE_REQUEST: 0xc0000010,
  /** The end-of-file marker has been reached. There is no valid data in the file beyond this marker. */
  END_OF_FILE: 0xc0000011,
  /** {Processing Continues} More processing is required (used in SPNEGO/NTLM challenge-response). */
  MORE_PROCESSING_REQUIRED: 0xc0000016,
  /** {Access Denied} A process has requested access to an object but has not been granted those access rights. */
  ACCESS_DENIED: 0xc0000022,
  /** {Buffer Too Small} The buffer is too small to contain the entry. No information has been written to the buffer. */
  BUFFER_TOO_SMALL: 0xc0000023,
  /** The object name is invalid. */
  OBJECT_NAME_INVALID: 0xc0000033,
  /** The object name is not found. */
  OBJECT_NAME_NOT_FOUND: 0xc0000034,
  /** The object name already exists. */
  OBJECT_NAME_COLLISION: 0xc0000035,
  /** The path %hs does not exist. */
  OBJECT_PATH_NOT_FOUND: 0xc000003a,
  /** A file cannot be opened because the share access flags are incompatible. */
  SHARING_VIOLATION: 0xc0000043,
  /** An operation involving EAs failed because the file system does not support EAs. */
  EAS_NOT_SUPPORTED: 0xc000004f,
  /** The file for which EAs were requested has no EAs. */
  NO_EAS_ON_FILE: 0xc0000052,
  /** A requested read/write cannot be granted due to a conflicting file lock. */
  FILE_LOCK_CONFLICT: 0xc0000054,
  /** A requested file lock cannot be granted due to other existing locks. */
  LOCK_NOT_GRANTED: 0xc0000055,
  /** The range specified in NtUnlockFile was not locked. */
  RANGE_NOT_LOCKED: 0xc000007e,
  /** A non-close operation has been requested of a file object that has a delete pending. */
  DELETE_PENDING: 0xc0000056,
  /** When trying to update a password, this return status indicates that the value provided as the current password is not correct. */
  WRONG_PASSWORD: 0xc000006a,
  /** The attempted logon is invalid. This is either due to a bad username or authentication information. */
  LOGON_FAILURE: 0xc000006d,
  /** Indicates a referenced user name and authentication information are valid, but some user account restriction has prevented successful authentication. */
  ACCOUNT_RESTRICTION: 0xc000006e,
  /** The referenced account is currently disabled and cannot be logged on to. */
  ACCOUNT_DISABLED: 0xc0000072,
  /** {Disk Full} There is not enough space on the disk. */
  DISK_FULL: 0xc000007f,
  /** A user has requested a type of logon (for example, interactive or network) that has not been granted. */
  LOGON_TYPE_NOT_GRANTED: 0xc000015b,
  /** The file that was specified as a target is a directory, and the caller specified that it could be anything but a directory. */
  FILE_IS_A_DIRECTORY: 0xc00000ba,
  /** The request is not supported. */
  NOT_SUPPORTED: 0xc00000bb,
  /** The network name cannot be found. */
  BAD_NETWORK_NAME: 0xc00000cc,
  /** The network name has been deleted. */
  NETWORK_NAME_DELETED: 0xc00000c9,
  /** Indicates that the directory trying to be deleted is not empty. */
  DIRECTORY_NOT_EMPTY: 0xc0000101,
  /** A requested opened file is not a directory. */
  NOT_A_DIRECTORY: 0xc0000103,
  /** Insufficient system resources exist to complete the API. */
  INSUFFICIENT_RESOURCES: 0xc000009a,
  /** Too many files are opened on a remote server. */
  TOO_MANY_OPENED_FILES: 0xc000011f,
  /** The I/O request was canceled. */
  CANCELLED: 0xc0000120,
  /** The file has been closed because the session was closed. */
  FILE_CLOSED: 0xc0000128,
  /** {Write Protect Error} The disk cannot be written to because it is write-protected. */
  MEDIA_WRITE_PROTECTED: 0xc00000a2,
  /** The requested operation requires a file system driver. */
  FS_DRIVER_REQUIRED: 0xc000019c,
  /** The user session has been deleted. */
  USER_SESSION_DELETED: 0xc0000203,
  /** The network session expired. */
  NETWORK_SESSION_EXPIRED: 0xc000035c,
  /** An SMB2 request was invalid. */
  INVALID_SMB: 0x00010002,
} as const;

/**
 * [MS-FSCC] Section 2.6 File Attributes
 *
 * "The following attributes are defined for files and directories. They can be
 * used in any combination unless noted in the description of the attribute's
 * meaning. There is no file attribute with the value 0x00000000 because a value
 * of 0x00000000 in the FileAttributes field means that the file attributes for
 * this file MUST NOT be changed when setting basic information for the file."
 */
export const FILE_ATTR = {
  /**
   * "A file or directory that is read-only. For a file, applications can read
   * the file but cannot write to it or delete it. For a directory, applications
   * cannot delete it, but applications can create and delete files from that
   * directory."
   */
  READONLY: 0x00000001,
  /** "A file or directory that is hidden. Files and directories marked with this attribute do not appear in an ordinary directory listing." */
  HIDDEN: 0x00000002,
  /** "A file or directory that the operating system uses a part of or uses exclusively." */
  SYSTEM: 0x00000004,
  /** "This item is a directory." */
  DIRECTORY: 0x00000010,
  /** "A file or directory that requires to be archived. Applications use this attribute to mark files for backup or removal." */
  ARCHIVE: 0x00000020,
  /**
   * "A file that does not have other attributes set. This flag is used to clear
   * all other flags by specifying it with no other flags set. This flag MUST be
   * ignored if other flags are set."
   */
  NORMAL: 0x00000080,
  /** "A file that is being used for temporary storage." */
  TEMPORARY: 0x00000100,
} as const;

/**
 * [MS-DTYP] Section 2.3.3 FILETIME
 *
 * "The FILETIME structure is a 64-bit value that represents the number of
 * 100-nanosecond intervals that have elapsed since January 1, 1601, Coordinated
 * Universal Time (UTC)."
 *
 * Epoch delta between 1601-01-01T00:00:00Z and 1970-01-01T00:00:00Z is
 * 11,644,473,600 seconds = 116,444,736,000,000,000 100-ns ticks.
 */
export const FILETIME_EPOCH_DIFF_100NS = 116444736000000000n;

/** Convert Unix epoch milliseconds to a Windows FILETIME (64-bit unsigned bigint). */
export function unixMsToFiletime(ms: number | undefined): bigint {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms <= 0) return 0n;
  return BigInt(Math.trunc(ms)) * 10000n + FILETIME_EPOCH_DIFF_100NS;
}

/** Convert a Windows FILETIME (64-bit unsigned bigint) to Unix epoch milliseconds, or null if 0/invalid. */
export function filetimeToUnixMs(ft: bigint): number | null {
  if (ft <= FILETIME_EPOCH_DIFF_100NS) return null;
  const ms = (ft - FILETIME_EPOCH_DIFF_100NS) / 10000n;
  const n = Number(ms);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * [MS-SMB2] Section 2.2.3 SMB2 NEGOTIATE Request — Dialects
 *
 * "Dialects (variable): An array of one or more 16-bit integers specifying the
 * supported dialect revision numbers."
 */
export const SMB2_DIALECT = {
  /** SMB 2.0.2 dialect revision number. */
  V202: 0x0202,
  /** SMB 2.1 dialect revision number. */
  V210: 0x0210,
  /** SMB 3.0 dialect revision number. */
  V300: 0x0300,
  /** SMB 3.0.2 dialect revision number. */
  V302: 0x0302,
  /** SMB 3.1.1 dialect revision number. */
  V311: 0x0311,
  /** Wildcard dialect revision number (used in SMB1-to-SMB2 multi-protocol negotiate). */
  WILDCARD: 0x02ff,
} as const;

/**
 * [MS-SMB2] Section 2.2.1.2 SMB2 Packet Header - SYNC — Command
 */
export const SMB2_CMD = {
  NEGOTIATE: 0x0000,
  SESSION_SETUP: 0x0001,
  LOGOFF: 0x0002,
  TREE_CONNECT: 0x0003,
  TREE_DISCONNECT: 0x0004,
  CREATE: 0x0005,
  CLOSE: 0x0006,
  FLUSH: 0x0007,
  READ: 0x0008,
  WRITE: 0x0009,
  LOCK: 0x000a,
  IOCTL: 0x000b,
  CANCEL: 0x000c,
  ECHO: 0x000d,
  QUERY_DIRECTORY: 0x000e,
  CHANGE_NOTIFY: 0x000f,
  QUERY_INFO: 0x0010,
  SET_INFO: 0x0011,
  OPLOCK_BREAK: 0x0012,
} as const;

/** Encode a JS string as UTF-16LE bytes (Windows UNICODE encoding per [MS-DTYP] §2.3.10). */
export function encodeUtf16Le(text: string): Uint8Array {
  const out = new Uint8Array(text.length * 2);
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    out[i * 2] = code & 0xff;
    out[i * 2 + 1] = (code >>> 8) & 0xff;
  }
  return out;
}

/** Decode UTF-16LE bytes into a JS string (strips optional trailing NUL if `stripNull`). */
export function decodeUtf16Le(bytes: Uint8Array, stripNull = false): string {
  const len = bytes.length & ~1;
  let end = len;
  if (stripNull) {
    while (end >= 2 && bytes[end - 2] === 0 && bytes[end - 1] === 0) end -= 2;
  }
  let out = "";
  for (let i = 0; i < end; i += 2) {
    const lo = bytes[i] ?? 0;
    const hi = bytes[i + 1] ?? 0;
    out += String.fromCharCode(lo | (hi << 8));
  }
  return out;
}

/** Encode an ASCII/OEM string as 1-byte characters (Latin-1/CP437 safe subset). */
export function encodeOem(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

/** Decode OEM/ASCII bytes into a JS string. */
export function decodeOem(bytes: Uint8Array, stripNull = false): string {
  let end = bytes.length;
  if (stripNull) {
    while (end > 0 && bytes[end - 1] === 0) end--;
  }
  let out = "";
  for (let i = 0; i < end; i++) out += String.fromCharCode(bytes[i] ?? 0);
  return out;
}

/** Concatenate byte arrays into a single newly allocated Uint8Array. */
export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

/** Constant-time byte equality check (for MAC/proof comparisons). */
export function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  return diff === 0;
}

/** Bounds-checked byte read with 0 fallback (strict noUncheckedIndexedAccess). */
export function u8(buf: ArrayLike<number>, idx: number): number {
  return buf[idx] ?? 0;
}

/** Bounds-checked 32-bit word read with 0 fallback (strict noUncheckedIndexedAccess). */
export function u32(buf: Uint32Array, idx: number): number {
  return buf[idx] ?? 0;
}
