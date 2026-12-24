// Lazy `/nix/store` NAR materializer for the worker-side 9P2000.L Linux root
// server (#2562 Phase 2).
//
// Populates `appDataFolder("linux")/nix/store/<drv>` (or a per-architecture store
// subdir such as `appDataFolder("linux")/nix/store/aarch64-linux/<drv>`) on first
// lookup/read directly inside the 9P worker:
//   1. Fetches `<hash>.narinfo` from a standard Nix binary cache.
//   2. Verifies the StorePath binding and optional Ed25519 signature against
//      configured trusted public keys (reusing the canonical Nix fingerprint
//      format from `spike/unkernel-engine`).
//   3. Fetches the NAR payload, verifies FileSize/FileHash, decompresses
//      (`none` or `gzip`, or a caller-supplied decoder), and verifies NarSize
//      and NarHash (SHA-256 in Nix-base32, SRI base64, or hex) before writing.
//   4. Extracts the `nix-archive-1` tree into a sibling staging path in
//      `LinuxRootFs` and atomically renames it into place so partial or corrupt
//      entries never become visible.
//   5. Coalesces concurrent first lookups/reads for the same store path into a
//      single download + extraction, and serves subsequent lookups straight
//      from persisted OPFS with zero network traffic.

import { decompress as decompressZstd } from "../../../../vendor/fzstd/fzstd.mjs";
import { YoreError } from "../../../std/errors.ts";
import type { LinuxRootFs, LinuxRootStat } from "./linux-root-fs.ts";
import { P9_DOTL_O } from "./ninep-protocol.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

/** Standard Nix base32 alphabet (omits e, o, t, u). */
export const NIX_BASE32_ALPHABET = "0123456789abcdfghijklmnpqrsvwxyz";

const NIX_BASE32_LOOKUP = (() => {
  const table = new Int8Array(128).fill(-1);
  for (let i = 0; i < NIX_BASE32_ALPHABET.length; i++) {
    table[NIX_BASE32_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

const STORE_ENTRY_RE = /^[0-9a-df-np-sv-z]{32}-[^/]+$/;

function isValidStoreEntryName(name: string): boolean {
  return !name.includes("\0") && STORE_ENTRY_RE.test(name);
}

export class NixStoreIntegrityError extends Error {
  readonly code = "EIO";
  constructor(message: string) {
    super(message);
    this.name = "NixStoreIntegrityError";
  }
}

export interface NarInfo {
  readonly storePath: string;
  readonly url: string;
  readonly compression: string;
  readonly fileHash?: string;
  readonly fileSize?: number;
  readonly narHash: string;
  readonly narSize: number;
  readonly references: readonly string[];
  readonly deriver?: string;
  readonly sigs: readonly string[];
}

export type NarNode =
  | {
      readonly kind: "regular";
      readonly executable: boolean;
      readonly contents: Uint8Array<ArrayBuffer>;
      /** Byte offset of the file contents inside the uncompressed NAR. */
      readonly offset: number;
      readonly size: number;
    }
  | {
      readonly kind: "symlink";
      readonly target: string;
    }
  | {
      readonly kind: "directory";
      readonly entries: readonly { readonly name: string; readonly node: NarNode }[];
    };

export interface NarIndexEntry {
  readonly type: "dir" | "file" | "symlink";
  readonly mode?: number;
  readonly size?: number;
  readonly start?: number;
  readonly target?: string;
}

export interface NixStoreMaterializerConfig {
  /** Base URL of a standard Nix binary cache (serving `<hash>.narinfo` + `nar/...`). */
  readonly cacheBaseUrl: string;
  /** Guest-root-relative store directory (default `"/nix/store"`, or `"/nix/store/<arch>"`). */
  readonly storeSubPath?: string;
  /** Trusted Nix Ed25519 public keys in `<name>:<base64>` form. */
  readonly trustedPublicKeys?: readonly string[];
  /** Require at least one valid signature matching `trustedPublicKeys`.
   *  Defaults to `true` when `trustedPublicKeys` is non-empty, `false` otherwise. */
  readonly requireSignature?: boolean;
  /** Cache 404 misses until `invalidate()` (default `true`). */
  readonly cacheNegativeLookups?: boolean;
}

export interface NixStoreMaterializerMetrics {
  readonly hits: number;
  readonly misses: number;
  readonly materialized: number;
  readonly coalesced: number;
  readonly integrityFailures: number;
  readonly fetchErrors: number;
  readonly bytesDownloaded: number;
  /** Those of a download still under way included. */
  readonly bytesReceived: number;
  readonly bytesExtracted: number;
}

export interface NixStoreMaterializerOptions {
  readonly fs: LinuxRootFs;
  readonly config: NixStoreMaterializerConfig;
  readonly fetchImpl?: typeof fetch;
  /** Ends every download when it aborts. */
  readonly signal?: AbortSignal;
  /** Optional custom decompressor for formats beyond `none` and `gzip` (e.g. xz/zstd). */
  readonly decompress?: (
    compression: string,
    bytes: Uint8Array<ArrayBuffer>,
  ) => Promise<Uint8Array<ArrayBuffer>>;
  /** Optional Ed25519 signature verifier override (defaults to Web Crypto Ed25519). */
  readonly verifyEd25519?: (
    publicKey: Uint8Array<ArrayBuffer>,
    message: Uint8Array<ArrayBuffer>,
    signature: Uint8Array<ArrayBuffer>,
  ) => Promise<boolean>;
  readonly now?: () => number;
}

export interface NixStoreMaterializer {
  readonly storeDirPath: string;
  readonly cacheBaseUrl: string;
  ensureStoreDir(): Promise<string>;
  isStoreEntryName(name: string): boolean;
  ensureMaterialized(entryName: string): Promise<LinuxRootStat | null>;
  invalidate(entryName?: string): void;
  metrics(): NixStoreMaterializerMetrics;
}

function unsharedCopy(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(bytes.byteLength);
  out.set(bytes);
  return out;
}

function normalizeGuestDir(path: string | undefined): string {
  if (!path) return "/nix/store";
  const cleaned = path.replace(/^\/+/, "").replace(/\/+$/, "");
  return cleaned ? `/${cleaned}` : "/nix/store";
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  let diff = 0;
  for (let i = 0; i < a.byteLength; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

function decodeBase64(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.trim();
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function decodeHex(hex: string): Uint8Array<ArrayBuffer> {
  if (hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    throw new NixStoreIntegrityError(`Invalid hex hash: ${hex}`);
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/** Encode raw digest bytes using Nix's reversed-byte base32 encoding. */
export function nixBase32Encode(bytes: Uint8Array): string {
  const n = bytes.byteLength;
  if (n === 0) return "";
  const len = Math.floor((n * 8 - 1) / 5) + 1;
  let out = "";
  for (let i = len - 1; i >= 0; i--) {
    const b = i * 5;
    const j = b >> 3;
    const k = b & 7;
    const lo = bytes[j] ?? 0;
    const hi = j + 1 < n ? (bytes[j + 1] ?? 0) : 0;
    const c = (lo >>> k) | (k > 3 ? hi << (8 - k) : 0);
    out += NIX_BASE32_ALPHABET[c & 31] ?? "0";
  }
  return out;
}

/** Decode a Nix base32 hash string into raw digest bytes. */
export function nixBase32Decode(str: string): Uint8Array<ArrayBuffer> {
  const len = str.length;
  const outLen = Math.floor((len * 5) / 8);
  const out = new Uint8Array(outLen);
  for (let n = 0; n < len; n++) {
    const ch = str.charCodeAt(len - 1 - n);
    const digit = ch < 128 ? (NIX_BASE32_LOOKUP[ch] ?? -1) : -1;
    if (digit < 0) {
      throw new NixStoreIntegrityError(`Invalid Nix base32 character in hash: ${str}`);
    }
    const b = n * 5;
    const i = b >> 3;
    const j = b & 7;
    if (i < outLen) {
      out[i] = (out[i] ?? 0) | ((digit << j) & 0xff);
    }
    const carry = digit >>> (8 - j);
    if (carry !== 0) {
      if (i + 1 >= outLen) {
        throw new NixStoreIntegrityError(`Overflow decoding Nix base32 hash: ${str}`);
      }
      out[i + 1] = (out[i + 1] ?? 0) | carry;
    }
  }
  return out;
}

export async function sha256Bytes(bytes: Uint8Array): Promise<Uint8Array<ArrayBuffer>> {
  const digest = await crypto.subtle.digest("SHA-256", unsharedCopy(bytes));
  return new Uint8Array(digest);
}

/** Compute `"sha256:<52-char nix-base32>"` for a byte buffer (matches `nix-hash --type sha256`). */
export async function computeNixSha256(bytes: Uint8Array): Promise<string> {
  return `sha256:${nixBase32Encode(await sha256Bytes(bytes))}`;
}

/** Parse a Nix SHA-256 hash in nix-base32 (`sha256:<52>`), hex (`sha256:<64>`), or SRI (`sha256-<b64>`). */
export function parseNixSha256(spec: string): Uint8Array<ArrayBuffer> {
  const trimmed = spec.trim();
  if (trimmed.startsWith("sha256-")) {
    const raw = decodeBase64(trimmed.slice("sha256-".length));
    if (raw.byteLength !== 32) {
      throw new NixStoreIntegrityError(`Invalid SRI SHA-256 length in ${trimmed}`);
    }
    return raw;
  }
  if (trimmed.startsWith("sha256:")) {
    const body = trimmed.slice("sha256:".length);
    if (body.length === 52) return nixBase32Decode(body);
    if (body.length === 64) return decodeHex(body);
    throw new NixStoreIntegrityError(`Unsupported SHA-256 hash format: ${trimmed}`);
  }
  throw new NixStoreIntegrityError(`Unsupported hash algorithm (expected sha256): ${trimmed}`);
}

/** Parse a standard Nix `.narinfo` document. */
export function parseNarInfo(text: string): NarInfo {
  let storePath = "";
  let url = "";
  let compression = "none";
  let fileHash: string | undefined;
  let fileSize: number | undefined;
  let narHash = "";
  let narSize = Number.NaN;
  let references: string[] = [];
  let deriver: string | undefined;
  const sigs: string[] = [];

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 1).trim();
    switch (key) {
      case "StorePath":
        storePath = val;
        break;
      case "URL":
        url = val;
        break;
      case "Compression":
        compression = val || "none";
        break;
      case "FileHash":
        fileHash = val;
        break;
      case "FileSize":
        fileSize = Number(val);
        break;
      case "NarHash":
        narHash = val;
        break;
      case "NarSize":
        narSize = Number(val);
        break;
      case "References":
        references = val ? val.split(/\s+/).filter(Boolean) : [];
        break;
      case "Deriver":
        deriver = val;
        break;
      case "Sig":
        if (val) sigs.push(val);
        break;
    }
  }

  if (!storePath.startsWith("/nix/store/")) {
    throw new NixStoreIntegrityError(`Invalid narinfo StorePath: ${storePath}`);
  }
  if (!url) {
    throw new NixStoreIntegrityError(`Missing narinfo URL for ${storePath}`);
  }
  if (!narHash) {
    throw new NixStoreIntegrityError(`Missing narinfo NarHash for ${storePath}`);
  }
  if (!Number.isSafeInteger(narSize) || narSize < 0) {
    throw new NixStoreIntegrityError(`Invalid narinfo NarSize for ${storePath}`);
  }
  if (fileSize !== undefined && (!Number.isSafeInteger(fileSize) || fileSize < 0)) {
    throw new NixStoreIntegrityError(`Invalid narinfo FileSize for ${storePath}`);
  }

  return {
    storePath,
    url,
    compression,
    fileHash,
    fileSize,
    narHash,
    narSize,
    references,
    deriver,
    sigs,
  };
}

/** Build the canonical Nix narinfo signature fingerprint. */
export function narInfoFingerprint(info: NarInfo): string {
  const refs = info.references
    .map((ref) => (ref.startsWith("/nix/store/") ? ref : `/nix/store/${ref}`))
    .join(",");
  return `1;${info.storePath};${info.narHash};${String(info.narSize)};${refs}`;
}

async function defaultVerifyEd25519(
  publicKey: Uint8Array<ArrayBuffer>,
  message: Uint8Array<ArrayBuffer>,
  signature: Uint8Array<ArrayBuffer>,
): Promise<boolean> {
  if (publicKey.byteLength !== 32 || signature.byteLength !== 64) return false;
  try {
    const key = await crypto.subtle.importKey("raw", publicKey, { name: "Ed25519" }, false, [
      "verify",
    ]);
    return await crypto.subtle.verify("Ed25519", key, signature, message);
  } catch {
    return false;
  }
}

/** Verify that at least one `Sig:` on `info` matches a key in `trustedPublicKeys`. */
export async function verifyNarInfoSignature(
  info: NarInfo,
  trustedPublicKeys: readonly string[],
  verifyEd25519 = defaultVerifyEd25519,
): Promise<boolean> {
  if (trustedPublicKeys.length === 0 || info.sigs.length === 0) return false;
  const keys = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const entry of trustedPublicKeys) {
    const colon = entry.indexOf(":");
    if (colon <= 0) continue;
    const name = entry.slice(0, colon);
    const keyB64 = entry.slice(colon + 1);
    try {
      keys.set(name, decodeBase64(keyB64));
    } catch {
      continue;
    }
  }
  const message = unsharedCopy(enc.encode(narInfoFingerprint(info)));
  for (const sigEntry of info.sigs) {
    const colon = sigEntry.indexOf(":");
    if (colon <= 0) continue;
    const keyName = sigEntry.slice(0, colon);
    const sigB64 = sigEntry.slice(colon + 1);
    const pub = keys.get(keyName);
    if (!pub) continue;
    let sigBytes: Uint8Array<ArrayBuffer>;
    try {
      sigBytes = decodeBase64(sigB64);
    } catch {
      continue;
    }
    if (await verifyEd25519(pub, message, sigBytes)) return true;
  }
  return false;
}

/** Parse a `nix-archive-1` binary archive strictly into a `NarNode` tree. */
export function parseNar(rawBytes: Uint8Array): NarNode {
  const bytes = unsharedCopy(rawBytes);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;

  function readField(): { start: number; length: number; data: Uint8Array<ArrayBuffer> } {
    if (offset + 8 > bytes.byteLength) {
      throw new NixStoreIntegrityError("Truncated NAR field length");
    }
    const lo = view.getUint32(offset, true);
    const hi = view.getUint32(offset + 4, true);
    const length = hi * 0x1_0000_0000 + lo;
    if (!Number.isSafeInteger(length) || length < 0) {
      throw new NixStoreIntegrityError("Invalid NAR field length");
    }
    const start = offset + 8;
    const padded = Math.ceil(length / 8) * 8;
    const next = start + padded;
    if (next > bytes.byteLength) {
      throw new NixStoreIntegrityError("Truncated NAR field payload");
    }
    for (let i = start + length; i < next; i++) {
      if (bytes[i] !== 0) {
        throw new NixStoreIntegrityError("Non-zero NAR padding bytes");
      }
    }
    offset = next;
    return { start, length, data: bytes.slice(start, start + length) };
  }

  function readStr(): string {
    return dec.decode(readField().data);
  }

  function expectStr(expected: string): void {
    const actual = readStr();
    if (actual !== expected) {
      throw new NixStoreIntegrityError(
        `Invalid NAR token: expected "${expected}", got "${actual}"`,
      );
    }
  }

  function parseNode(): NarNode {
    expectStr("(");
    expectStr("type");
    const kind = readStr();
    if (kind === "regular") {
      let token = readStr();
      let executable = false;
      if (token === "executable") {
        expectStr("");
        executable = true;
        token = readStr();
      }
      if (token !== "contents") {
        throw new NixStoreIntegrityError(`Invalid NAR regular file token: ${token}`);
      }
      const field = readField();
      expectStr(")");
      return {
        kind: "regular",
        executable,
        contents: field.data,
        offset: field.start,
        size: field.length,
      };
    }
    if (kind === "symlink") {
      expectStr("target");
      const target = readStr();
      if (!target || target.includes("\0")) {
        throw new NixStoreIntegrityError("Invalid NAR symlink target");
      }
      expectStr(")");
      return { kind: "symlink", target };
    }
    if (kind === "directory") {
      const entries: { name: string; node: NarNode }[] = [];
      let prevName: string | null = null;
      for (;;) {
        const token = readStr();
        if (token === ")") break;
        if (token !== "entry") {
          throw new NixStoreIntegrityError(`Invalid NAR directory token: ${token}`);
        }
        expectStr("(");
        expectStr("name");
        const name = readStr();
        if (!name || name === "." || name === ".." || name.includes("/") || name.includes("\0")) {
          throw new NixStoreIntegrityError(`Unsafe NAR directory entry name: ${name}`);
        }
        if (prevName !== null && name <= prevName) {
          throw new NixStoreIntegrityError(`Unsorted or duplicate NAR directory entry: ${name}`);
        }
        prevName = name;
        expectStr("node");
        const child = parseNode();
        expectStr(")");
        entries.push({ name, node: child });
      }
      return { kind: "directory", entries };
    }
    throw new NixStoreIntegrityError(`Unknown NAR node type: ${kind}`);
  }

  expectStr("nix-archive-1");
  const root = parseNode();
  if (offset !== bytes.byteLength) {
    throw new NixStoreIntegrityError("Trailing bytes after NAR root node");
  }
  return root;
}

/** Serialize a `NarNode` tree into exact `nix-archive-1` wire bytes. */
export function encodeNar(root: NarNode): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  let total = 0;

  function pushField(raw: Uint8Array): void {
    const length = raw.byteLength;
    const padded = Math.ceil(length / 8) * 8;
    const block = new Uint8Array(8 + padded);
    const dv = new DataView(block.buffer);
    dv.setUint32(0, length >>> 0, true);
    dv.setUint32(4, Math.floor(length / 0x1_0000_0000) >>> 0, true);
    block.set(raw, 8);
    chunks.push(block);
    total += block.byteLength;
  }

  function pushStr(s: string): void {
    pushField(enc.encode(s));
  }

  function writeNode(node: NarNode): void {
    pushStr("(");
    pushStr("type");
    if (node.kind === "regular") {
      pushStr("regular");
      if (node.executable) {
        pushStr("executable");
        pushStr("");
      }
      pushStr("contents");
      pushField(node.contents);
      pushStr(")");
      return;
    }
    if (node.kind === "symlink") {
      pushStr("symlink");
      pushStr("target");
      pushStr(node.target);
      pushStr(")");
      return;
    }
    pushStr("directory");
    const sorted = [...node.entries].sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of sorted) {
      pushStr("entry");
      pushStr("(");
      pushStr("name");
      pushStr(entry.name);
      pushStr("node");
      writeNode(entry.node);
      pushStr(")");
    }
    pushStr(")");
  }

  pushStr("nix-archive-1");
  writeNode(root);

  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

/** Index a verified NAR into byte-range file offsets (compatible with signed-NAR range reads). */
export function indexNar(narBytes: Uint8Array, rootPath: string): Record<string, NarIndexEntry> {
  const root = parseNar(narBytes);
  const out: Record<string, NarIndexEntry> = {};

  function walk(path: string, node: NarNode): void {
    if (node.kind === "directory") {
      out[path] = { type: "dir", mode: 0o555 };
      for (const entry of node.entries) {
        walk(`${path}/${entry.name}`, entry.node);
      }
    } else if (node.kind === "regular") {
      out[path] = {
        type: "file",
        mode: node.executable ? 0o555 : 0o444,
        size: node.size,
        start: node.offset,
      };
    } else {
      out[path] = { type: "symlink", target: node.target };
    }
  }

  walk(rootPath, root);
  return out;
}

async function defaultDecompress(
  compression: string,
  bytes: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const fmt = compression.toLowerCase();
  if (fmt === "none" || fmt === "") return bytes;
  if (fmt === "gzip" || fmt === "gz") {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("DecompressionStream is unavailable for gzip NAR decompression");
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
    const buf = await new Response(stream).arrayBuffer();
    return new Uint8Array(buf);
  }
  if (fmt === "zstd" || fmt === "zst") {
    return unsharedCopy(decompressZstd(bytes));
  }
  throw new Error(`Unsupported NAR compression "${compression}" without custom decompressor`);
}

async function removeTreeRecursive(
  fs: LinuxRootFs,
  parentInodeId: string,
  name: string,
): Promise<void> {
  const st = await fs.lookup(parentInodeId, name).catch(() => null);
  if (!st) return;
  if (st.kind === "directory") {
    const entries = await fs.readdir(st.inodeId).catch(() => []);
    for (const entry of entries) {
      if (entry.name === "." || entry.name === "..") continue;
      await removeTreeRecursive(fs, st.inodeId, entry.name);
    }
    await fs.unlink(parentInodeId, name, true).catch(() => undefined);
    return;
  }
  await fs.unlink(parentInodeId, name, false).catch(() => undefined);
}

async function extractNarNode(
  fs: LinuxRootFs,
  parentInodeId: string,
  name: string,
  node: NarNode,
): Promise<number> {
  if (node.kind === "regular") {
    const mode = node.executable ? 0o555 : 0o444;
    const { handle } = await fs.createFile(
      parentInodeId,
      name,
      mode,
      0,
      0,
      P9_DOTL_O.RDWR | P9_DOTL_O.CREAT | P9_DOTL_O.TRUNC,
    );
    try {
      if (node.contents.byteLength > 0) {
        await fs.write(handle, 0, node.contents);
      }
      await fs.fsync(handle, false);
    } finally {
      await fs.close(handle);
    }
    return node.contents.byteLength;
  }
  if (node.kind === "symlink") {
    await fs.symlink(parentInodeId, name, node.target, 0, 0);
    return 0;
  }
  const dirStat = await fs.mkdir(parentInodeId, name, 0o555, 0, 0);
  let extracted = 0;
  for (const entry of node.entries) {
    extracted += await extractNarNode(fs, dirStat.inodeId, entry.name, entry.node);
  }
  return extracted;
}

export function createNixStoreMaterializer(
  options: NixStoreMaterializerOptions,
): NixStoreMaterializer {
  const { fs, config, signal } = options;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const decompressImpl = options.decompress ?? defaultDecompress;
  const verifyEd25519 = options.verifyEd25519 ?? defaultVerifyEd25519;
  const now = options.now ?? (() => Date.now());
  const cacheBaseUrl = config.cacheBaseUrl.replace(/\/+$/, "");
  const storeDirPath = normalizeGuestDir(config.storeSubPath);
  const storeSegments = storeDirPath.split("/").filter(Boolean);
  const trustedPublicKeys = config.trustedPublicKeys ?? [];
  const requireSignature = config.requireSignature ?? trustedPublicKeys.length > 0;
  const cacheNegativeLookups = config.cacheNegativeLookups ?? true;

  let storeDirInodeId: string | null = null;
  const inFlight = new Map<string, Promise<LinuxRootStat | null>>();
  const negativeCache = new Set<string>();
  let stagingSeq = 0;

  let hits = 0;
  let misses = 0;
  let materialized = 0;
  let coalesced = 0;
  let integrityFailures = 0;
  let fetchErrors = 0;
  let bytesDownloaded = 0;
  let bytesReceived = 0;

  async function readBody(response: Response): Promise<Uint8Array<ArrayBuffer>> {
    const reader = response.body?.getReader();
    if (!reader) return new Uint8Array(await response.arrayBuffer());
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      bytesReceived += value.byteLength;
    }
    return new Uint8Array(await new Blob(parts).arrayBuffer());
  }
  let bytesExtracted = 0;

  async function ensureStoreDir(): Promise<string> {
    if (storeDirInodeId) {
      const stillThere = await fs.getattr(storeDirInodeId).catch(() => null);
      if (stillThere && stillThere.kind === "directory") return storeDirInodeId;
      storeDirInodeId = null;
    }
    let cur = fs.rootInodeId;
    for (const seg of storeSegments) {
      const existing = await fs.lookup(cur, seg);
      if (existing) {
        if (existing.kind !== "directory") {
          throw new YoreError(`ENOTDIR: ${seg} in ${storeDirPath}`, "ENOTDIR");
        }
        cur = existing.inodeId;
      } else {
        try {
          const created = await fs.mkdir(cur, seg, 0o755, 0, 0);
          cur = created.inodeId;
        } catch {
          const raced = await fs.lookup(cur, seg);
          if (!raced || raced.kind !== "directory") {
            throw new YoreError(`EIO: failed to create ${storeDirPath}`, "EIO");
          }
          cur = raced.inodeId;
        }
      }
    }
    storeDirInodeId = cur;
    return cur;
  }

  function resolveCacheUrl(relPath: string): string {
    const clean = relPath.replace(/^\/+/, "");
    return `${cacheBaseUrl}/${clean}`;
  }

  async function materializeOne(
    dirInodeId: string,
    entryName: string,
  ): Promise<LinuxRootStat | null> {
    const digest = entryName.slice(0, 32);
    const narInfoUrl = resolveCacheUrl(`${digest}.narinfo`);
    let narInfoResp: Response;
    try {
      narInfoResp = await fetchImpl(narInfoUrl, { signal });
    } catch (error) {
      fetchErrors += 1;
      throw new YoreError(
        `EIO: failed to fetch ${narInfoUrl}: ${error instanceof Error ? error.message : String(error)}`,
        "EIO",
      );
    }

    if (narInfoResp.status === 404) {
      misses += 1;
      if (cacheNegativeLookups) negativeCache.add(entryName);
      return null;
    }
    if (!narInfoResp.ok) {
      fetchErrors += 1;
      throw new YoreError(
        `EIO: narinfo HTTP ${String(narInfoResp.status)} for ${entryName}`,
        "EIO",
      );
    }

    const narInfoText = await narInfoResp.text();
    let info: NarInfo;
    try {
      info = parseNarInfo(narInfoText);
    } catch (error) {
      integrityFailures += 1;
      throw error;
    }

    const expectedStorePath = `/nix/store/${entryName}`;
    if (info.storePath !== expectedStorePath) {
      integrityFailures += 1;
      throw new NixStoreIntegrityError(
        `StorePath mismatch: requested ${expectedStorePath}, narinfo declared ${info.storePath}`,
      );
    }

    if (requireSignature) {
      const validSig = await verifyNarInfoSignature(info, trustedPublicKeys, verifyEd25519);
      if (!validSig) {
        integrityFailures += 1;
        throw new NixStoreIntegrityError(`Untrusted or invalid narinfo signature for ${entryName}`);
      }
    }

    const narUrl = resolveCacheUrl(info.url);
    let narResp: Response;
    try {
      narResp = await fetchImpl(narUrl, { signal });
    } catch (error) {
      fetchErrors += 1;
      throw new YoreError(
        `EIO: failed to fetch NAR ${narUrl}: ${error instanceof Error ? error.message : String(error)}`,
        "EIO",
      );
    }
    if (!narResp.ok) {
      fetchErrors += 1;
      throw new YoreError(`EIO: NAR HTTP ${String(narResp.status)} for ${entryName}`, "EIO");
    }

    let wireBytes: Uint8Array<ArrayBuffer>;
    try {
      wireBytes = await readBody(narResp);
    } catch (error) {
      fetchErrors += 1;
      throw new YoreError(
        `EIO: failed to fetch NAR ${narUrl}: ${error instanceof Error ? error.message : String(error)}`,
        "EIO",
      );
    }
    bytesDownloaded += wireBytes.byteLength;

    if (info.fileSize !== undefined && wireBytes.byteLength !== info.fileSize) {
      integrityFailures += 1;
      throw new NixStoreIntegrityError(
        `FileSize mismatch for ${entryName}: expected ${String(info.fileSize)}, got ${String(wireBytes.byteLength)}`,
      );
    }
    if (info.fileHash) {
      const expectedFileDigest = parseNixSha256(info.fileHash);
      const actualFileDigest = await sha256Bytes(wireBytes);
      if (!bytesEqual(expectedFileDigest, actualFileDigest)) {
        integrityFailures += 1;
        throw new NixStoreIntegrityError(`FileHash mismatch for ${entryName}`);
      }
    }

    let narBytes: Uint8Array<ArrayBuffer>;
    try {
      narBytes = await decompressImpl(info.compression, wireBytes);
    } catch (error) {
      integrityFailures += 1;
      throw new NixStoreIntegrityError(
        `NAR decompression failed for ${entryName}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (narBytes.byteLength !== info.narSize) {
      integrityFailures += 1;
      throw new NixStoreIntegrityError(
        `NarSize mismatch for ${entryName}: expected ${String(info.narSize)}, got ${String(narBytes.byteLength)}`,
      );
    }
    const expectedNarDigest = parseNixSha256(info.narHash);
    const actualNarDigest = await sha256Bytes(narBytes);
    if (!bytesEqual(expectedNarDigest, actualNarDigest)) {
      integrityFailures += 1;
      throw new NixStoreIntegrityError(`NarHash mismatch for ${entryName}`);
    }

    let rootNode: NarNode;
    try {
      rootNode = parseNar(narBytes);
    } catch (error) {
      integrityFailures += 1;
      throw error;
    }

    const tmpName = `.nar-tmp-${digest}-${String(now())}-${String(++stagingSeq)}`;
    try {
      const extracted = await extractNarNode(fs, dirInodeId, tmpName, rootNode);
      const raced = await fs.lookup(dirInodeId, entryName);
      if (raced) {
        await removeTreeRecursive(fs, dirInodeId, tmpName);
        return raced;
      }
      await fs.rename(dirInodeId, tmpName, dirInodeId, entryName);
      bytesExtracted += extracted;
      materialized += 1;
      negativeCache.delete(entryName);
      return await fs.lookup(dirInodeId, entryName);
    } catch (error) {
      await removeTreeRecursive(fs, dirInodeId, tmpName);
      throw error;
    }
  }

  return {
    storeDirPath,
    cacheBaseUrl,
    ensureStoreDir,
    isStoreEntryName(name: string): boolean {
      return isValidStoreEntryName(name);
    },
    ensureMaterialized(entryName: string): Promise<LinuxRootStat | null> {
      if (!isValidStoreEntryName(entryName)) return Promise.resolve(null);
      if (cacheNegativeLookups && negativeCache.has(entryName)) {
        misses += 1;
        return Promise.resolve(null);
      }
      const running = inFlight.get(entryName);
      if (running) {
        coalesced += 1;
        return running;
      }
      const work = (async (): Promise<LinuxRootStat | null> => {
        const dirInodeId = await ensureStoreDir();
        const existing = await fs.lookup(dirInodeId, entryName);
        if (existing) {
          hits += 1;
          return existing;
        }
        return await materializeOne(dirInodeId, entryName);
      })().finally(() => {
        if (inFlight.get(entryName) === work) inFlight.delete(entryName);
      });
      inFlight.set(entryName, work);
      return work;
    },
    invalidate(entryName?: string): void {
      if (entryName) negativeCache.delete(entryName);
      else negativeCache.clear();
    },
    metrics(): NixStoreMaterializerMetrics {
      return {
        hits,
        misses,
        materialized,
        coalesced,
        integrityFailures,
        fetchErrors,
        bytesDownloaded,
        bytesReceived,
        bytesExtracted,
      };
    },
  };
}
