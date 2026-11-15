import { requiredValue as checkedInvariant } from "../../../platform/required-value.ts";
/** Stream the SW's locally uploaded media cache without assembling it all in
 * memory. URLs are exact keys; bytes are addressed by their SHA-256 suffix. */
export const LOCAL_MEDIA_TRANSFER_SCHEMA = 1;
export const MAX_LOCAL_MEDIA_BYTES = 12 * 1024 * 1024;
const MAX_LINE_CHARS = 18 * 1024 * 1024;
const encoder = new TextEncoder();

export interface LocalMediaEntry {
  readonly url: string;
  readonly mime: string;
  readonly blob: Blob;
}

export interface ParsedLocalMediaEntry extends LocalMediaEntry {
  readonly sha256: string;
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function mediaSha256(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

async function chain(previous: string, line: string): Promise<string> {
  return mediaSha256(encoder.encode(previous + "\n" + line));
}

function base64(bytes: Uint8Array): string {
  const parts: string[] = [];
  for (let offset = 0; offset < bytes.length; offset += 32768)
    parts.push(String.fromCharCode(...bytes.subarray(offset, offset + 32768)));
  return btoa(parts.join(""));
}

function unbase64(value: unknown): Uint8Array<ArrayBuffer> {
  if (
    typeof value !== "string" ||
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)
  )
    throw new TypeError("Invalid local media bytes");
  const binary = atob(value);
  if (binary.length > MAX_LOCAL_MEDIA_BYTES) throw new TypeError("Local media is too large");
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join("\0") === [...keys].sort().join("\0")
  );
}

function originOf(value: unknown): string {
  if (typeof value !== "string" || value.length > 512)
    throw new TypeError("Invalid local media origin");
  const parsed = new URL(value);
  if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.origin !== value)
    throw new TypeError("Invalid local media origin");
  return value;
}

export function mediaHashFromUrl(value: unknown, origin: string): string {
  if (typeof value !== "string" || value.length > 4096)
    throw new TypeError("Invalid local media URL");
  const parsed = new URL(value);
  const match = /\/media\/([0-9a-f]{64})$/.exec(parsed.pathname);
  if (
    parsed.origin !== origin ||
    parsed.username ||
    parsed.password ||
    parsed.href !== value ||
    parsed.search ||
    parsed.hash ||
    !match
  )
    throw new TypeError("Invalid local media URL");
  return checkedInvariant(match[1], "required match[1]");
}

export function validLocalMediaMime(value: unknown): value is string {
  if (typeof value !== "string" || !value || value.length > 128) return false;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return false;
  }
  return true;
}

/** Input is sorted by URL and stable until the export finishes. */
export async function* exportLocalMediaTransfer(
  origin: string,
  source: AsyncIterable<LocalMediaEntry>,
): AsyncGenerator<Uint8Array> {
  originOf(origin);
  const head = JSON.stringify({ kind: "head", schema: LOCAL_MEDIA_TRANSFER_SCHEMA, origin });
  yield encoder.encode(head + "\n");
  let digest = await chain("", head);
  let count = 0;
  let previous = "";
  for await (const { url, mime, blob } of source) {
    const sha256 = mediaHashFromUrl(url, origin);
    if (url <= previous) throw new TypeError("Unsorted or duplicate local media URL");
    previous = url;
    if (!validLocalMediaMime(mime) || !(blob instanceof Blob) || blob.size > MAX_LOCAL_MEDIA_BYTES)
      throw new TypeError("Invalid local media response");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if ((await mediaSha256(bytes)) !== sha256)
      throw new TypeError("Local media URL does not match its bytes");
    const line = JSON.stringify({
      kind: "media",
      url,
      mime,
      size: bytes.length,
      sha256,
      data: base64(bytes),
    });
    digest = await chain(digest, line);
    yield encoder.encode(line + "\n");
    count++;
  }
  yield encoder.encode(JSON.stringify({ kind: "end", count, sha256: digest }) + "\n");
}

async function* lines(source: AsyncIterable<Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let pending = "";
  for await (const bytes of source) {
    pending += decoder.decode(bytes, { stream: true });
    let newline: number;
    while ((newline = pending.indexOf("\n")) >= 0) {
      if (newline > MAX_LINE_CHARS) throw new TypeError("Local media line is too large");
      yield pending.slice(0, newline);
      pending = pending.slice(newline + 1);
    }
    if (pending.length > MAX_LINE_CHARS) throw new TypeError("Local media line is too large");
  }
  pending += decoder.decode();
  if (pending) yield pending;
}

export async function* parseLocalMediaTransfer(
  source: AsyncIterable<Uint8Array>,
): AsyncGenerator<ParsedLocalMediaEntry, { count: number; sha256: string; origin: string }> {
  let phase: "head" | "media" | "end" = "head";
  let origin = "";
  let digest = "";
  let count = 0;
  let previous = "";
  for await (const line of lines(source)) {
    if (!line || line.length > MAX_LINE_CHARS || phase === "end")
      throw new TypeError("Invalid local media transfer line");
    const row: unknown = JSON.parse(line);
    if (phase === "head") {
      if (!exactKeys(row, ["kind", "schema", "origin"]) || row.kind !== "head" || row.schema !== 1)
        throw new TypeError("Unsupported local media transfer format");
      origin = originOf(row.origin);
      digest = await chain("", line);
      phase = "media";
      continue;
    }
    if (exactKeys(row, ["kind", "count", "sha256"]) && row.kind === "end") {
      if (row.count !== count || row.sha256 !== digest)
        throw new TypeError("Local media transfer digest or count differs");
      phase = "end";
      continue;
    }
    if (!exactKeys(row, ["kind", "url", "mime", "size", "sha256", "data"]) || row.kind !== "media")
      throw new TypeError("Invalid local media record");
    const sha256 = mediaHashFromUrl(row.url, origin);
    const url = row.url as string;
    if (url <= previous || row.sha256 !== sha256 || !validLocalMediaMime(row.mime))
      throw new TypeError("Invalid or duplicate local media URL");
    previous = url;
    const bytes = unbase64(row.data);
    if (row.size !== bytes.length || (await mediaSha256(bytes)) !== sha256)
      throw new TypeError("Local media bytes or digest differ");
    digest = await chain(digest, line);
    count++;
    yield { url, mime: row.mime, sha256, blob: new Blob([bytes], { type: row.mime }) };
  }
  if (phase !== "end") throw new TypeError("Local media transfer is incomplete");
  return { count, sha256: digest, origin };
}
