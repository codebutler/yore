/** Stream one Linux disk-journal chunk at a time. The format is deliberately
 * separate from userFS: the IndexedDB Blob database is a distinct owner. */
export const DISK_JOURNAL_TRANSFER_SCHEMA = 1;
const MAX_CHUNK_BYTES = 32 * 1024 * 1024;
const MAX_LINE_CHARS = 48 * 1024 * 1024;
const encoder = new TextEncoder();

export interface DiskJournalChunk {
  readonly mode: "mmu" | "nommu";
  readonly path: string;
  readonly blob: Blob;
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function hash(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
}

async function chain(previous: string, line: string): Promise<string> {
  return hash(encoder.encode(previous + "\n" + line));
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
    throw new TypeError("Invalid disk journal bytes");
  const binary = atob(value);
  if (binary.length > MAX_CHUNK_BYTES) throw new TypeError("Disk journal chunk is too large");
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function validLocation(mode: unknown, path: unknown): asserts mode is "mmu" | "nommu" {
  if (mode !== "mmu" && mode !== "nommu") throw new TypeError("Invalid Linux disk mode");
  const disk = mode === "mmu" ? "vdb" : "vdb-nommu";
  const prefix = "/Home/Library/Linux/disks/" + disk + ".journal/";
  if (
    typeof path !== "string" ||
    !path.startsWith(prefix) ||
    !/^frame-[0-9]{8,}\/chunk-[0-9]{8,}$/.test(path.slice(prefix.length))
  )
    throw new TypeError("Invalid Linux disk chunk path");
}

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join("\0") === [...keys].sort().join("\0")
  );
}

/** Input must be sorted by mode then path and stable while this runs. */
export async function* exportDiskJournalTransfer(
  source: AsyncIterable<DiskJournalChunk>,
): AsyncGenerator<Uint8Array> {
  const head = JSON.stringify({ kind: "head", schema: DISK_JOURNAL_TRANSFER_SCHEMA });
  yield encoder.encode(head + "\n");
  let digest = await chain("", head);
  let count = 0;
  let previous = "";
  for await (const { mode, path, blob } of source) {
    validLocation(mode, path);
    const key = mode + "\0" + path;
    if (key <= previous) throw new TypeError("Unsorted or duplicate Linux disk chunk");
    previous = key;
    if (!(blob instanceof Blob) || blob.size > MAX_CHUNK_BYTES)
      throw new TypeError("Linux disk chunk is too large");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const line = JSON.stringify({
      kind: "chunk",
      mode,
      path,
      size: bytes.length,
      sha256: await hash(bytes),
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
      if (newline > MAX_LINE_CHARS) throw new TypeError("Disk journal line is too large");
      yield pending.slice(0, newline);
      pending = pending.slice(newline + 1);
    }
    if (pending.length > MAX_LINE_CHARS) throw new TypeError("Disk journal line is too large");
  }
  pending += decoder.decode();
  if (pending) yield pending;
}

/** Validate each record and final chain before declaring the stream complete. */
export async function* parseDiskJournalTransfer(
  source: AsyncIterable<Uint8Array>,
): AsyncGenerator<DiskJournalChunk, { count: number; sha256: string }> {
  let phase: "head" | "chunks" | "end" = "head";
  let digest = "";
  let count = 0;
  let previous = "";
  for await (const line of lines(source)) {
    if (!line || line.length > MAX_LINE_CHARS || phase === "end")
      throw new TypeError("Invalid disk journal transfer line");
    const row: unknown = JSON.parse(line);
    if (phase === "head") {
      if (!exactKeys(row, ["kind", "schema"]) || row.kind !== "head" || row.schema !== 1)
        throw new TypeError("Unsupported disk journal transfer format");
      digest = await chain("", line);
      phase = "chunks";
      continue;
    }
    if (exactKeys(row, ["kind", "count", "sha256"]) && row.kind === "end") {
      if (row.count !== count || row.sha256 !== digest)
        throw new TypeError("Disk journal transfer digest or count differs");
      phase = "end";
      continue;
    }
    if (!exactKeys(row, ["kind", "mode", "path", "size", "sha256", "data"]) || row.kind !== "chunk")
      throw new TypeError("Invalid disk journal transfer record");
    if (typeof row.path !== "string") throw new TypeError("Invalid Linux disk chunk path");
    const path = row.path;
    validLocation(row.mode, path);
    const key = row.mode + "\0" + path;
    if (key <= previous) throw new TypeError("Unsorted or duplicate Linux disk chunk");
    previous = key;
    const bytes = unbase64(row.data);
    if (
      row.size !== bytes.length ||
      typeof row.sha256 !== "string" ||
      row.sha256 !== (await hash(bytes))
    )
      throw new TypeError("Linux disk chunk digest or size differs");
    digest = await chain(digest, line);
    count++;
    yield { mode: row.mode, path, blob: new Blob([bytes]) };
  }
  if (phase !== "end") throw new TypeError("Disk journal transfer is incomplete");
  return { count, sha256: digest };
}
