// scripts/atlas/tiger/append-ledger.ts
// What a build appended to each of its scratch files, so it can tell a file
// it reads back from the one it wrote.
//
// A write that returned is not proof the bytes are on disk. The national
// 2010 publish run (Actions run 44864338132) lost a bucket file's blocks
// when the runner VM's disk failed a writeback mid county pass: the kernel
// logged `I/O error, dev vda` and ext4's "failed to convert unwritten
// extents ... potential data loss" for the file's inode, while every
// `appendFileSync` had returned. An hour later the street pass read a block
// of NULs inside a record and died with a bare `JSON Parse error:
// Unterminated string`. Now each read is checked against the bytes and the
// running CRC-32 of what was appended, and a mismatch names the file.
import { appendFileSync, closeSync, existsSync, openSync, readFileSync, readSync } from "node:fs";
import { crc32 } from "node:zlib";

/** What was appended to one file: its length in bytes and their CRC-32. */
export interface Appended {
  bytes: number;
  crc: number;
}

export class AppendLedger {
  readonly #files = new Map<string, Appended>();

  /** Appends `text` (UTF-8) to `path` and records it. */
  append(path: string, text: string): void {
    const data = Buffer.from(text, "utf8");
    const was = this.#files.get(path) ?? { bytes: 0, crc: 0 };
    appendFileSync(path, data);
    this.#files.set(path, { bytes: was.bytes + data.length, crc: crc32(data, was.crc) });
  }

  /** Every file appended to, in the order first appended. */
  paths(): string[] {
    return [...this.#files.keys()];
  }

  /** What was appended to `path`, or undefined when nothing was. */
  appended(path: string): Appended | undefined {
    return this.#files.get(path);
  }

  /** `path`'s text, after checking it is exactly what was appended. */
  readText(path: string): string {
    const want = this.#expect(path);
    const data = readFileSync(path);
    check(path, want, data.length, crc32(data));
    return data.toString("utf8");
  }

  /**
   * `forEachLine` over `path`, then a check that the file was exactly what
   * was appended. An error from `fn` names the file and record.
   */
  forEachLine(path: string, fn: (line: string) => void, chunkBytes?: number): void {
    const want = this.#expect(path);
    let crc = 0;
    let record = 0;
    const bytes = forEachLine(
      path,
      (l) => {
        record++;
        try {
          fn(l);
        } catch (e) {
          throw new Error(
            `${path} record ${String(record)}: ${e instanceof Error ? e.message : String(e)}`,
            { cause: e },
          );
        }
      },
      chunkBytes,
      (chunk) => {
        crc = crc32(chunk, crc);
      },
    );
    check(path, want, bytes, crc);
  }

  #expect(path: string): Appended {
    const want = this.#files.get(path);
    if (!want) throw new Error(`${path}: this build appended nothing to it`);
    if (!existsSync(path))
      throw new Error(`${path}: missing (this build appended ${String(want.bytes)} bytes to it)`);
    return want;
  }
}

/**
 * Calls `fn` with each non-empty line of a UTF-8 text file, read 4 MB at a
 * time: the file is never one string, nor its lines one array (California's
 * 2006 address NDJSON is 508 MB). `onChunk` sees the raw bytes as they are
 * read; the result is how many there were.
 */
export function forEachLine(
  path: string,
  fn: (line: string) => void,
  chunkBytes = 4 * 1048576,
  onChunk?: (bytes: Uint8Array) => void,
): number {
  const fd = openSync(path, "r");
  const buf = new Uint8Array(chunkBytes);
  const decoder = new TextDecoder();
  let rest = "";
  let at = 0;
  try {
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, at);
      if (n === 0) break;
      at += n;
      onChunk?.(buf.subarray(0, n));
      const text = rest + decoder.decode(buf.subarray(0, n), { stream: true });
      const lines = text.split("\n");
      rest = lines.pop() ?? "";
      for (const l of lines) if (l) fn(l);
    }
    rest += decoder.decode();
    if (rest) fn(rest);
  } finally {
    closeSync(fd);
  }
  return at;
}

function check(path: string, want: Appended, bytes: number, crc: number): void {
  if (bytes === want.bytes && crc === want.crc) return;
  const hex = (n: number) => n.toString(16).padStart(8, "0");
  throw new Error(
    `${path}: not what this build wrote (appended ${String(want.bytes)} bytes, crc32 ${hex(want.crc)}; read ${String(bytes)} bytes, crc32 ${hex(crc)}). The disk lost or changed it after the write returned; check the kernel log for I/O errors.`,
  );
}
