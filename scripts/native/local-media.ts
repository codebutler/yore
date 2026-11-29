import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  mediaHashFromUrl,
  mediaSha256,
  MAX_LOCAL_MEDIA_BYTES,
  validLocalMediaMime,
} from "../../sdk/system/nostr/internal/local-media-transfer.ts";

export interface LocalMediaReceiptEntry {
  readonly url: string;
  readonly sha256: string;
  readonly mime: string;
  readonly size: number;
}

export interface LocalMediaReceipt {
  readonly schema: 1;
  readonly section: "local-media";
  readonly origin: string;
  readonly count: number;
  readonly sha256: string;
  readonly entries: readonly LocalMediaReceiptEntry[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

async function load(profile: string): Promise<Map<string, LocalMediaReceiptEntry>> {
  const path = join(profile, "local-media-import-receipt.json");
  let size: number;
  try {
    size = (await stat(path)).size;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return new Map();
    throw error;
  }
  if (size > 32 * 1024 * 1024) throw new TypeError("Local media receipt is too large");
  const value: unknown = JSON.parse(await readFile(path, "utf8"));
  if (!isRecord(value)) throw new TypeError("Invalid local media receipt");
  const receipt: Record<string, unknown> = value;
  if (
    receipt.schema !== 1 ||
    receipt.section !== "local-media" ||
    !Array.isArray(receipt.entries) ||
    receipt.count !== receipt.entries.length ||
    typeof receipt.origin !== "string" ||
    typeof receipt.sha256 !== "string" ||
    !/^[0-9a-f]{64}$/.test(receipt.sha256)
  )
    throw new TypeError("Invalid local media receipt");
  const parsedOrigin = new URL(receipt.origin);
  if (
    (parsedOrigin.protocol !== "http:" && parsedOrigin.protocol !== "https:") ||
    parsedOrigin.origin !== receipt.origin
  )
    throw new TypeError("Invalid local media receipt origin");
  const entries = new Map<string, LocalMediaReceiptEntry>();
  const receiptEntries: unknown[] = receipt.entries;
  for (const entry of receiptEntries) {
    if (
      !entry ||
      typeof entry !== "object" ||
      !("url" in entry) ||
      !("sha256" in entry) ||
      !("mime" in entry) ||
      !("size" in entry) ||
      typeof entry.url !== "string" ||
      typeof entry.sha256 !== "string" ||
      entry.sha256 !== mediaHashFromUrl(entry.url, receipt.origin) ||
      !validLocalMediaMime(entry.mime) ||
      typeof entry.size !== "number" ||
      !Number.isSafeInteger(entry.size) ||
      entry.size < 0 ||
      entry.size > MAX_LOCAL_MEDIA_BYTES ||
      entries.has(entry.url)
    )
      throw new TypeError("Invalid local media receipt entry");
    entries.set(entry.url, {
      url: entry.url,
      sha256: entry.sha256,
      mime: entry.mime,
      size: entry.size,
    });
  }
  return entries;
}

/** Resolve only URLs explicitly present in a staged transfer. An absent
 * receipt leaves ordinary remote fetching unchanged. A damaged local record
 * fails visibly instead of silently switching to a remote response. */
export function nativeLocalMedia(profile: string) {
  let entries: Promise<Map<string, LocalMediaReceiptEntry>> | null = null;
  return {
    async read(url: string, signal?: AbortSignal): Promise<Uint8Array | null> {
      entries ??= load(profile);
      const entry = (await entries).get(url);
      if (!entry) return null;
      const bytes = new Uint8Array(
        await readFile(join(profile, "local-media", entry.sha256), { signal }),
      );
      if (bytes.length !== entry.size || (await mediaSha256(bytes)) !== entry.sha256)
        throw new Error("Staged local media differs from its receipt");
      return bytes;
    },
  };
}
