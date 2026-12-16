// Bijective ASCII-safe encoding for OPFS directory/file entry segments.
//
// Chromium on Linux converts JS entry names passed to OPFS
// `FileSystemDirectoryHandle.{getFileHandle,getDirectoryHandle,removeEntry}`
// through the process's `LC_CTYPE` locale. When headless Linux runners or
// containers run with `LANG`/`LC_ALL` unset or set to `C`/`POSIX`
// (`ANSI_X3.4-1968`), any non-ASCII code point (e.g. Debian's
// `/etc/ssl/certs/NetLock_Arany_=Class_Gold=_Főtanúsítvány.pem`) converts to
// an empty path and rejects with `TypeMismatchError` on the parent directory.
// Chromium also rejects `\` in OPFS names across all platforms (`TypeError`),
// and control characters can be rejected or mangled by host filesystems.
//
// Ordinary printable ASCII segments (excluding `\` and the escape prefix) are
// stored completely unchanged so existing OPFS trees remain directly readable.
// Only segments that require escaping are prefixed with `OPFS_ENCODED_PREFIX`
// and percent-encoded over their UTF-8 bytes, keeping the mapping strictly
// 1-to-1 and reversible.

export const OPFS_ENCODED_PREFIX = "__yore_u8_";

const enc = new TextEncoder();
const dec = new TextDecoder("utf-8", { fatal: true });

export function needsOpfsSegmentEncoding(segment: string): boolean {
  if (segment.startsWith(OPFS_ENCODED_PREFIX)) return true;
  for (let i = 0; i < segment.length; i++) {
    const code = segment.charCodeAt(i);
    if (code < 0x20 || code >= 0x7f || code === 0x5c) return true;
  }
  return false;
}

export function encodeOpfsSegment(segment: string): string {
  if (!needsOpfsSegmentEncoding(segment)) return segment;
  const bytes = enc.encode(segment);
  let out = OPFS_ENCODED_PREFIX;
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i] as number;
    if (b >= 0x20 && b <= 0x7e && b !== 0x25 && b !== 0x5c) {
      out += String.fromCharCode(b);
    } else {
      out += `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return out;
}

function hexNibble(code: number): number {
  if (code >= 0x30 && code <= 0x39) return code - 0x30;
  if (code >= 0x41 && code <= 0x46) return code - 0x41 + 10;
  if (code >= 0x61 && code <= 0x66) return code - 0x61 + 10;
  return -1;
}

export function decodeOpfsSegment(stored: string): string {
  if (!stored.startsWith(OPFS_ENCODED_PREFIX)) return stored;
  const body = stored.slice(OPFS_ENCODED_PREFIX.length);
  const bytes: number[] = [];
  for (let i = 0; i < body.length; i++) {
    const ch = body.charCodeAt(i);
    if (ch === 0x25 && i + 2 < body.length) {
      const hi = hexNibble(body.charCodeAt(i + 1));
      const lo = hexNibble(body.charCodeAt(i + 2));
      if (hi >= 0 && lo >= 0) {
        bytes.push((hi << 4) | lo);
        i += 2;
        continue;
      }
      return stored;
    }
    if (ch > 0x7f) return stored;
    bytes.push(ch);
  }
  try {
    return dec.decode(new Uint8Array(bytes));
  } catch {
    return stored;
  }
}
