import { createModuleWorker, terminateWorker } from "../../../platform/make-worker.ts";
import type {
  FileDragExport,
  FileDragEntry,
} from "../../../platform/renderer/file-transfer-contract.ts";

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value >>> 0;
});

/** Stored ZIP: no compression, exact bytes and UTF-8 names. Chunked CRC work
 * yields between chunks so preparing a large drag cannot monopolize input. */
export async function encodeTransferZip(
  entries: readonly FileDragEntry[],
): Promise<FileDragExport> {
  const files: FileDragExport[] = [];
  function flatten(entries: readonly FileDragEntry[], prefix = "", depth = 0) {
    if (depth >= 256) throw new Error("Export tree is too deep");
    const names = new Set<string>();
    for (const entry of entries) {
      if (
        !entry.name ||
        entry.name === "." ||
        entry.name === ".." ||
        /[\\/:]/.test(entry.name) ||
        entry.name.includes(String.fromCharCode(0)) ||
        names.has(entry.name)
      )
        throw new Error(`Invalid transfer entry: ${entry.name}`);
      names.add(entry.name);
      const name = prefix + entry.name;
      if ("children" in entry) {
        files.push({ name: name + "/", mime: "", bytes: new Uint8Array() });
        flatten(entry.children, name + "/", depth + 1);
      } else files.push({ ...entry, name });
    }
  }
  flatten(entries);
  if (files.length > 65535) throw new Error("Too many files for a transfer ZIP");
  const local: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = new TextEncoder().encode(file.name);
    if (name.length > 65535 || file.bytes.length >= 0xffffffff)
      throw new Error("Transfer exceeds ZIP limits");
    let crc = 0xffffffff;
    for (let start = 0; start < file.bytes.length; start += 65536) {
      const end = Math.min(file.bytes.length, start + 65536);
      for (let index = start; index < end; index++) {
        const byte = file.bytes[index];
        const table = byte === undefined ? undefined : crcTable[(crc ^ byte) & 255];
        if (table === undefined) throw new RangeError("Invalid ZIP checksum input");
        crc = table ^ (crc >>> 8);
      }
      if (end < file.bytes.length) await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const header = new Uint8Array(30 + name.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 0x800, true);
    view.setUint16(12, 33, true); // 1980-01-01, deterministic DOS date.
    view.setUint32(14, crc, true);
    view.setUint32(18, file.bytes.length, true);
    view.setUint32(22, file.bytes.length, true);
    view.setUint16(26, name.length, true);
    header.set(name, 30);
    const record = new Uint8Array(46 + name.length);
    const directory = new DataView(record.buffer);
    directory.setUint32(0, 0x02014b50, true);
    directory.setUint16(4, 20, true);
    record.set(header.subarray(4, 30), 6);
    directory.setUint32(38, file.name.endsWith("/") ? 0x10 : 0, true);
    directory.setUint32(42, offset, true);
    record.set(name, 46);
    local.push(header, file.bytes);
    central.push(record);
    offset += header.length + file.bytes.length;
    if (offset >= 0xffffffff) throw new Error("Transfer exceeds ZIP limits");
  }
  const directorySize = central.reduce((size, part) => size + part.length, 0);
  if (offset + directorySize >= 0xffffffff) throw new Error("Transfer exceeds ZIP limits");
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, files.length, true);
  view.setUint16(10, files.length, true);
  view.setUint32(12, directorySize, true);
  view.setUint32(16, offset, true);
  const blob = new Blob([...local, ...central, end].map((part) => Uint8Array.from(part).buffer));
  return {
    name: "Selected files.zip",
    mime: "application/zip",
    bytes: new Uint8Array(await blob.arrayBuffer()),
  };
}

export function transferZip(files: readonly FileDragEntry[]): Promise<FileDragExport> {
  return new Promise((resolve, reject) => {
    const worker = createModuleWorker(new URL("./transfer-zip-worker.ts", import.meta.url));
    worker.onmessage = (event: MessageEvent<{ file?: FileDragExport; error?: string }>) => {
      void terminateWorker(worker).then(() => {
        if (event.data.file) resolve(event.data.file);
        else reject(new Error(event.data.error || "Transfer ZIP failed"));
      }, reject);
    };
    worker.onerror = (event) => {
      event.preventDefault();
      void terminateWorker(worker).then(
        () => reject(new Error(event.message || "Transfer ZIP worker failed")),
        reject,
      );
    };
    try {
      worker.postMessage(files);
    } catch (error) {
      void terminateWorker(worker).then(() => reject(error), reject);
    }
  });
}
