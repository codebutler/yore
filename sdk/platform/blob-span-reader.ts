/** Worker-only synchronous reads for engines whose filesystem ABI cannot
 *  await: the bytes of a Blob from `start`, `length` of them. */
export type BlobSpanReader = (start: number, length: number) => Uint8Array<ArrayBuffer>;

/** Whether a Blob is a file of the computer's, by the path a runtime with no
 *  FileReaderSync gives it (`openAsBlob`). */
function filePath(blob: Blob): string | null {
  const name: unknown = Reflect.get(blob, "name");
  return !(blob instanceof File) && typeof name === "string" && name.startsWith("/") ? name : null;
}

interface FileReads {
  openSync(path: string, flags: "r"): number;
  fstatSync(file: number): { readonly size: number };
  closeSync(file: number): void;
  readSync(file: number, bytes: Uint8Array, offset: number, length: number, at: number): number;
}

/** Reads the file at `path`, open for as long as its worker lives. Null for a
 *  Blob that is only part of the file: a slice keeps the file's path, but
 *  does not say where it starts. */
function fileSpanReader(path: string, size: number): BlobSpanReader | null {
  const scope = globalThis as unknown as {
    process?: { getBuiltinModule?: (name: string) => unknown };
  };
  const fs = scope.process?.getBuiltinModule?.("node:fs") as FileReads | undefined;
  if (!fs) throw new Error("This worker cannot read a file synchronously");
  const file = fs.openSync(path, "r");
  if (fs.fstatSync(file).size !== size) {
    fs.closeSync(file);
    return null;
  }
  return (start, length) => {
    const bytes = new Uint8Array(length);
    let read = 0;
    while (read < length) {
      const count = fs.readSync(file, bytes, read, length - read, start + read);
      if (!count) break;
      read += count;
    }
    return bytes.slice(0, read);
  };
}

export async function createBlobSpanReader(blob: Blob): Promise<BlobSpanReader> {
  if (typeof FileReaderSync !== "undefined") {
    const reader = new FileReaderSync();
    return (start, length) =>
      new Uint8Array(reader.readAsArrayBuffer(blob.slice(start, start + length)));
  }
  const path = filePath(blob);
  const reads = path === null ? null : fileSpanReader(path, blob.size);
  if (reads) return reads;
  const bytes = new Uint8Array(await blob.arrayBuffer());
  return (start, length) => bytes.slice(start, start + length);
}

declare const FileReaderSync:
  | { new (): { readAsArrayBuffer(blob: Blob): ArrayBuffer } }
  | undefined;
