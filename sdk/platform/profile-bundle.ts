import { isUnknownArray } from "../std/array.ts";
import { bytesToHex } from "../std/hex.ts";

/** Unified, streaming browser-to-native profile transfer bundle codec and
 * shared browser storage owner / host-mount inventory classifiers (#2706).
 * Pure platform module: no DOM, no Node fs, safe in browsers and Bun tests. */

export const PROFILE_BUNDLE_SCHEMA = 1;
export const PROFILE_BUNDLE_SECTIONS = [
  "storage",
  "user-fs",
  "identity",
  "linux-disk",
  "local-media",
  "ndk-cache",
] as const;

export type ProfileBundleSection = (typeof PROFILE_BUNDLE_SECTIONS)[number];
export type BrowserHomeBackend = "opfs" | "indexeddb";

export type ProfileOwnerState =
  | "section-available"
  | "legacy-copy-check"
  | "reauthorization-required"
  | "transfer-required"
  | "redownloadable-cache"
  | "unknown";

export interface BrowserProfileOwner {
  readonly kind: "indexeddb" | "cache";
  readonly name: string;
  readonly state: ProfileOwnerState;
}

export interface BrowserProfileInventory {
  readonly owners: readonly BrowserProfileOwner[];
  readonly localSettingCount: number;
  /** Owners not directly inside the basic preferences/service/VFS section set. */
  readonly uncovered: readonly BrowserProfileOwner[];
}

export interface BrowserStorageCatalog {
  readonly indexedDB?: { databases(): Promise<readonly { name?: string }[]> };
  readonly caches?: { keys(): Promise<string[]> };
  readonly localStorage?: { readonly length: number };
}

export interface BrowserHostMountGrant {
  readonly key: string;
  readonly name: string | null;
}

export interface BrowserHostMountInventory {
  readonly schema: 1;
  readonly owner: "yore-host-mounts";
  readonly grants: readonly BrowserHostMountGrant[];
}

export interface ProfileBundleHeader {
  readonly bundleId: string;
  readonly exportedAt: number;
  readonly homeBackend: BrowserHomeBackend;
  readonly origin: string;
  readonly inventory: BrowserProfileInventory;
  readonly hostMounts: BrowserHostMountInventory;
}

export interface ProfileBundleSectionSummary {
  readonly bytes: number;
  readonly sha256: string;
}

export type ProfileBundleSectionSummaries = Record<
  ProfileBundleSection,
  ProfileBundleSectionSummary
>;

/** Whose archive it says it is: BIP-340 over its id and hash, both hex. The codec
 * only checks its form (`profileBundleSigner` in `sdk/system` checks that it holds). */
export interface ProfileBundleSignature {
  readonly pubkey: string;
  readonly sig: string;
}

export type ProfileBundleEvent =
  | { readonly kind: "head"; readonly header: ProfileBundleHeader }
  | { readonly kind: "section-start"; readonly section: ProfileBundleSection }
  | {
      readonly kind: "section-chunk";
      readonly section: ProfileBundleSection;
      readonly bytes: Uint8Array;
    }
  | {
      readonly kind: "section-end";
      readonly section: ProfileBundleSection;
      readonly bytes: number;
      readonly sha256: string;
    }
  | {
      readonly kind: "end";
      readonly bundleId: string;
      readonly sections: ProfileBundleSectionSummaries;
      readonly sha256: string;
      /** Null in an archive from an older Yore. */
      readonly signature: ProfileBundleSignature | null;
    };

const CHUNK_SIZE = 256 * 1024;
const MAX_CHUNK_BASE64_LENGTH = Math.ceil(CHUNK_SIZE / 3) * 4;
const MAX_LINE_LENGTH = 8 * 1024 * 1024;
const encoder = new TextEncoder();

const SECTION_DATABASES = new Set([
  "yore-vfs",
  "yore-files",
  "yore-identity",
  "yore-netfs",
  "yore-nostr",
  "yore-netweb",
  "yore-program-beacon",
  "yore-program-chirp",
  "yore-program-wire",
  "yore-program-chat",
]);
const LEGACY_DATABASES = new Set(["yore-beacon", "yore-chirp", "wire", "yore-chat"]);
const REDOWNLOADABLE_CACHES = new Set(["webllm/model", "webllm/wasm", "webllm/config"]);

export function classifyBrowserProfileOwner(
  kind: BrowserProfileOwner["kind"],
  name: string,
): ProfileOwnerState {
  if (kind === "indexeddb") {
    if (SECTION_DATABASES.has(name)) return "section-available";
    if (LEGACY_DATABASES.has(name)) return "legacy-copy-check";
    if (name === "yore-host-mounts") return "reauthorization-required";
    if (name.startsWith("yore-linux-disk-")) return "transfer-required";
    if (name === "yore-ndk-cache") return "transfer-required";
    return "unknown";
  }
  if (name === "yore-media-local-v1") return "transfer-required";
  if (REDOWNLOADABLE_CACHES.has(name) || name.startsWith("linux-debian-"))
    return "redownloadable-cache";
  return "unknown";
}

/** Enumerate browser storage owner names without opening databases or caches. */
export async function inspectBrowserProfileOwners(
  host: BrowserStorageCatalog = globalThis as BrowserStorageCatalog,
): Promise<BrowserProfileInventory> {
  if (
    typeof host.indexedDB?.databases !== "function" ||
    typeof host.caches?.keys !== "function" ||
    !host.localStorage
  )
    throw new Error("Browser storage owners cannot be enumerated; profile transfer is incomplete");
  const [databases, caches] = await Promise.all([host.indexedDB.databases(), host.caches.keys()]);
  const names = databases.map((db) => {
    if (typeof db.name !== "string" || !db.name)
      throw new Error("An IndexedDB owner has no name; profile transfer is incomplete");
    return db.name;
  });
  const owners: BrowserProfileOwner[] = [
    ...names.map((name) => ({
      kind: "indexeddb" as const,
      name,
      state: classifyBrowserProfileOwner("indexeddb", name),
    })),
    ...caches.map((name) => ({
      kind: "cache" as const,
      name,
      state: classifyBrowserProfileOwner("cache", name),
    })),
  ].sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  const localSettingCount = host.localStorage.length;
  return {
    owners,
    localSettingCount,
    uncovered: owners.filter((owner) => owner.state !== "section-available"),
  };
}

export function validateBrowserHostMountInventory(value: unknown): BrowserHostMountInventory {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError("Invalid browser folder-grant inventory");
  const source = value as Record<string, unknown>;
  if (source.schema !== 1 || source.owner !== "yore-host-mounts" || !Array.isArray(source.grants))
    throw new TypeError("Invalid browser folder-grant inventory");
  if (source.grants.length > 4096)
    throw new TypeError("Too many browser folder grants to inventory");
  const grants = source.grants.map((item: unknown) => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new TypeError("Invalid browser folder grant");
    const grant = item as Record<string, unknown>;
    if (
      typeof grant.key !== "string" ||
      !grant.key ||
      (grant.name !== null && typeof grant.name !== "string")
    )
      throw new TypeError("Invalid browser folder grant");
    return { key: grant.key, name: grant.name };
  });
  if (new Set(grants.map((grant) => grant.key)).size !== grants.length)
    throw new TypeError("Duplicate browser folder grant");
  return { schema: 1, owner: "yore-host-mounts", grants };
}

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`Invalid ${label}`);
  return value as Record<string, unknown>;
}

function isSafeNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

function validateSignature(value: unknown): ProfileBundleSignature {
  const { pubkey, sig } = asObject(value, "profile bundle signature");
  if (!isSha256(pubkey) || typeof sig !== "string" || !/^[0-9a-f]{128}$/.test(sig))
    throw new TypeError("Invalid profile bundle signature");
  return { pubkey, sig };
}

function base64(bytes: Uint8Array): string {
  const pieces: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 32768)
    pieces.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
  return btoa(pieces.join(""));
}

function unbase64(value: unknown): Uint8Array {
  if (typeof value === "string" && value.length > MAX_CHUNK_BASE64_LENGTH)
    throw new TypeError("Profile bundle chunk is too large");
  if (
    typeof value !== "string" ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  )
    throw new TypeError("Invalid profile bundle bytes");
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < bytes.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function chainHash(previous: string, payload: string): Promise<string> {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(`${previous}\n${payload}`)),
  );
  return bytesToHex(digest);
}

function validateInventoryShape(value: unknown): BrowserProfileInventory {
  const raw = asObject(value, "profile bundle inventory");
  if (
    !Array.isArray(raw.owners) ||
    !Array.isArray(raw.uncovered) ||
    !isSafeNonNegative(raw.localSettingCount) ||
    raw.owners.length > 4096
  )
    throw new TypeError("Invalid profile bundle inventory");
  const owners: BrowserProfileOwner[] = raw.owners.map((entry: unknown) => {
    const row = asObject(entry, "profile bundle owner");
    if (
      (row.kind !== "indexeddb" && row.kind !== "cache") ||
      typeof row.name !== "string" ||
      !row.name ||
      typeof row.state !== "string"
    )
      throw new TypeError("Invalid profile bundle owner");
    const expectedState = classifyBrowserProfileOwner(row.kind, row.name);
    if (row.state !== expectedState)
      throw new TypeError(`Profile bundle owner state mismatch for ${row.name}`);
    return { kind: row.kind, name: row.name, state: expectedState };
  });
  const uncovered = owners.filter((owner) => owner.state !== "section-available");
  if (JSON.stringify(raw.uncovered) !== JSON.stringify(uncovered))
    throw new TypeError("Profile bundle uncovered owners do not match owners");
  return { owners, localSettingCount: raw.localSettingCount, uncovered };
}

function validateHeader(value: unknown): ProfileBundleHeader {
  const raw = asObject(value, "profile bundle header");
  if (
    typeof raw.bundleId !== "string" ||
    !raw.bundleId ||
    raw.bundleId.length > 128 ||
    typeof raw.exportedAt !== "number" ||
    !Number.isFinite(raw.exportedAt) ||
    (raw.homeBackend !== "opfs" && raw.homeBackend !== "indexeddb") ||
    typeof raw.origin !== "string" ||
    !raw.origin
  )
    throw new TypeError("Invalid profile bundle header");
  return {
    bundleId: raw.bundleId,
    exportedAt: raw.exportedAt,
    homeBackend: raw.homeBackend,
    origin: raw.origin,
    inventory: validateInventoryShape(raw.inventory),
    hostMounts: validateBrowserHostMountInventory(raw.hostMounts),
  };
}

/** Re-chunk an arbitrary byte async iterable into fixed maximum-size chunks so
 * neither export lines nor memory buffers exceed CHUNK_SIZE. */
async function* boundedChunks(source: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;
  const flush = (limit: number): Uint8Array => {
    const out = new Uint8Array(limit);
    let written = 0;
    while (written < limit && pending.length) {
      const head = pending[0];
      if (!head) break;
      const take = Math.min(head.byteLength, limit - written);
      out.set(head.subarray(0, take), written);
      written += take;
      if (take === head.byteLength) pending.shift();
      else pending[0] = head.subarray(take);
    }
    pendingBytes -= limit;
    return out;
  };
  for await (const chunk of source) {
    if (!chunk.byteLength) continue;
    pending.push(chunk);
    pendingBytes += chunk.byteLength;
    while (pendingBytes >= CHUNK_SIZE) yield flush(CHUNK_SIZE);
  }
  if (pendingBytes > 0) yield flush(pendingBytes);
}

/** Stream all six profile sections into one authenticated NDJSON bundle.
 * If `verifyBeforeEnd` throws (e.g. concurrent browser mutation detected), the
 * bundle footer is never emitted so any partial file is guaranteed invalid. */
export async function* exportProfileBundle(
  header: ProfileBundleHeader,
  sections: Readonly<Record<ProfileBundleSection, () => AsyncIterable<Uint8Array>>>,
  options?: {
    readonly verifyBeforeEnd?: () => Promise<void>;
    /** Signs the hash over every line before the footer. */
    readonly sign?: (bundle: {
      readonly bundleId: string;
      readonly sha256: string;
    }) => Promise<ProfileBundleSignature>;
    readonly onSection?: (section: ProfileBundleSection, phase: "start" | "end") => void;
  },
): AsyncGenerator<Uint8Array> {
  const validHeader = validateHeader(header);
  let bundleChain = "";
  const emit = async (payload: unknown): Promise<Uint8Array> => {
    const json = JSON.stringify(payload);
    if (json.length > MAX_LINE_LENGTH) throw new Error("Profile bundle line is too large");
    bundleChain = await chainHash(bundleChain, json);
    return encoder.encode(`${json}\n`);
  };
  yield await emit(["bundle-head", PROFILE_BUNDLE_SCHEMA, validHeader]);
  const summary = {} as Record<ProfileBundleSection, ProfileBundleSectionSummary>;
  for (const section of PROFILE_BUNDLE_SECTIONS) {
    options?.onSection?.(section, "start");
    yield await emit(["section-start", section]);
    let index = 0;
    let totalBytes = 0;
    let sectionChain = await chainHash("", `section:${section}`);
    for await (const chunk of boundedChunks(sections[section]())) {
      const encoded = base64(chunk);
      sectionChain = await chainHash(sectionChain, encoded);
      totalBytes += chunk.byteLength;
      yield await emit(["section-chunk", section, index, encoded]);
      index++;
    }
    summary[section] = { bytes: totalBytes, sha256: sectionChain };
    yield await emit(["section-end", section, summary[section]]);
    options?.onSection?.(section, "end");
  }
  if (options?.verifyBeforeEnd) await options.verifyBeforeEnd();
  const { bundleId } = validHeader;
  const signature = await options?.sign?.({ bundleId, sha256: bundleChain });
  const footer = ["bundle-end", bundleId, summary, bundleChain, ...(signature ? [signature] : [])];
  yield encoder.encode(`${JSON.stringify(footer)}\n`);
}

async function* readLines(source: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  for await (const chunk of source) {
    pending += decoder.decode(chunk, { stream: true });
    if (pending.length > MAX_LINE_LENGTH + chunk.byteLength)
      throw new TypeError("Profile bundle line is too large");
    for (let newline = pending.indexOf("\n"); newline >= 0; newline = pending.indexOf("\n")) {
      const line = pending.slice(0, newline);
      if (line.length > MAX_LINE_LENGTH) throw new TypeError("Profile bundle line is too large");
      yield line;
      pending = pending.slice(newline + 1);
    }
  }
  pending += decoder.decode();
  if (pending) throw new TypeError("Profile bundle ends in an incomplete line");
}

/** Stream-parse and authenticate a unified profile bundle. Callers must keep
 * extracted sections in a private staging directory until `end` is yielded. */
export async function* parseProfileBundle(
  source: AsyncIterable<Uint8Array>,
): AsyncGenerator<ProfileBundleEvent> {
  let bundleChain = "";
  let header: ProfileBundleHeader | null = null;
  let sectionIndex = 0;
  let activeSection: ProfileBundleSection | null = null;
  let activeChunkIndex = 0;
  let activeBytes = 0;
  let activeChain = "";
  const summaries = {} as Record<ProfileBundleSection, ProfileBundleSectionSummary>;
  let ended = false;

  for await (const raw of readLines(source)) {
    if (ended) throw new TypeError("Profile bundle has trailing data");
    let line: unknown;
    try {
      line = JSON.parse(raw);
    } catch {
      throw new TypeError("Profile bundle contains corrupt JSON");
    }
    if (!isUnknownArray(line) || typeof line[0] !== "string")
      throw new TypeError("Invalid profile bundle frame");

    if (line[0] === "bundle-end") {
      if (!header || activeSection !== null || sectionIndex !== PROFILE_BUNDLE_SECTIONS.length)
        throw new TypeError("Profile bundle ended before all sections completed");
      if (
        (line.length !== 4 && line.length !== 5) ||
        line[1] !== header.bundleId ||
        !isSha256(line[3]) ||
        line[3] !== bundleChain
      )
        throw new TypeError("Profile bundle integrity hash or id mismatch");
      const footerSummary = asObject(line[2], "profile bundle summary");
      if (Object.keys(footerSummary).length !== PROFILE_BUNDLE_SECTIONS.length)
        throw new TypeError("Profile bundle summary section count mismatch");
      for (const section of PROFILE_BUNDLE_SECTIONS) {
        const expected = summaries[section];
        const actual = asObject(footerSummary[section], `profile bundle summary ${section}`);
        if (actual.bytes !== expected.bytes || actual.sha256 !== expected.sha256)
          throw new TypeError(`Profile bundle summary mismatch for ${section}`);
      }
      const signature = line.length === 5 ? validateSignature(line[4]) : null;
      ended = true;
      yield {
        kind: "end",
        bundleId: header.bundleId,
        sections: summaries,
        sha256: bundleChain,
        signature,
      };
      continue;
    }

    bundleChain = await chainHash(bundleChain, raw);

    if (!header) {
      if (line[0] !== "bundle-head" || line.length !== 3 || line[1] !== PROFILE_BUNDLE_SCHEMA)
        throw new TypeError("Unsupported or missing profile bundle header");
      header = validateHeader(line[2]);
      yield { kind: "head", header };
      continue;
    }

    if (line[0] === "section-start") {
      if (activeSection !== null || sectionIndex >= PROFILE_BUNDLE_SECTIONS.length)
        throw new TypeError("Unexpected profile bundle section start");
      const expectedSection = PROFILE_BUNDLE_SECTIONS[sectionIndex];
      if (!expectedSection || line.length !== 2 || line[1] !== expectedSection)
        throw new TypeError("Out-of-order or unknown profile bundle section");
      activeSection = expectedSection;
      activeChunkIndex = 0;
      activeBytes = 0;
      activeChain = await chainHash("", `section:${expectedSection}`);
      yield { kind: "section-start", section: expectedSection };
      continue;
    }

    if (line[0] === "section-chunk") {
      if (
        activeSection === null ||
        line.length !== 4 ||
        line[1] !== activeSection ||
        line[2] !== activeChunkIndex
      )
        throw new TypeError("Unexpected or out-of-order profile bundle chunk");
      const bytes = unbase64(line[3]);
      if (bytes.byteLength === 0 || bytes.byteLength > CHUNK_SIZE)
        throw new TypeError("Invalid profile bundle chunk length");
      activeChain = await chainHash(activeChain, line[3] as string);
      activeBytes += bytes.byteLength;
      activeChunkIndex++;
      yield { kind: "section-chunk", section: activeSection, bytes };
      continue;
    }

    if (line[0] === "section-end") {
      if (activeSection === null || line.length !== 3 || line[1] !== activeSection)
        throw new TypeError("Unexpected profile bundle section end");
      const meta = asObject(line[2], "profile bundle section summary");
      if (meta.bytes !== activeBytes || !isSha256(meta.sha256) || meta.sha256 !== activeChain)
        throw new TypeError(`Profile bundle section ${activeSection} failed integrity check`);
      const finishedSection = activeSection;
      summaries[finishedSection] = { bytes: activeBytes, sha256: activeChain };
      activeSection = null;
      sectionIndex++;
      yield {
        kind: "section-end",
        section: finishedSection,
        bytes: activeBytes,
        sha256: activeChain,
      };
      continue;
    }

    throw new TypeError(`Unknown profile bundle frame: ${line[0]}`);
  }

  if (!ended) throw new TypeError("Profile bundle is truncated or incomplete");
}
