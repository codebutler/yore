// The GPU program seed linked into the native library
// (sdk/platform/native/skia/programs.bin): the Metal programs Skia built while
// the desktop ran, which a fresh install compiles while it launches instead of
// inside its first frames (WarmJob in sdk/platform/native/skia/bindings.cc).
//
//   bun scripts/native/program-seed.ts <skia-programs.bin> [more ...]
//
// writes the seed from the program files runs left in their app's caches
// directory (`Library/Caches/<bundle id>/skia-programs.bin`; on the iPad
// Simulator, under the app's data container), the first file's programs
// first: give the launch's first, since that order is the order they compile
// in. Record again when vendor/skia's commit changes; the native side ignores
// another build's seed, and program-seed.test.ts fails until it is redone.
//
// One seed serves every Apple GPU: Skia turns its shaders into the same Metal
// source on each (MSL 2.0; no capability that differs between them reaches the
// source, GrMtlCaps::initShaderCaps), and a program a device would key
// differently only costs a compile nothing uses.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** The seed, from the repository's root. metal.rs links it in, so recording it
 *  again needs a relink (the iOS template's stamp and the macOS library's
 *  manifest both count it as a source). */
export const PROGRAM_SEED = "sdk/platform/native/skia/programs.bin";
export const PROGRAM_FILE_MAGIC = 0x43505359;
export const PROGRAM_FILE_FORMAT = 2;
export const PROGRAM_FILE_HEADER = 16;

/** A record's checksum: FNV-1a over its key and its data. */
export function programChecksum(...parts: readonly Buffer[]): number {
  let hash = 0x811c9dc5;
  for (const part of parts)
    for (const byte of part) hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  return hash;
}

function record(key: Buffer, data: Buffer): Buffer {
  const header = Buffer.alloc(12);
  header.writeUInt32LE(key.length, 0);
  header.writeUInt32LE(data.length, 4);
  header.writeUInt32LE(programChecksum(key, data), 8);
  return Buffer.concat([header, key, data]);
}

export interface ProgramFile {
  readonly format: number;
  readonly milestone: number;
  /** The first four bytes of the Skia commit that wrote it. */
  readonly revision: number;
  readonly programs: readonly { readonly key: Buffer; readonly data: Buffer }[];
}

/** Reads a program file (`readProgramFile`, bindings.cc); throws when it is
 *  not whole. */
export function readProgramFile(bytes: Buffer): ProgramFile {
  if (bytes.length < PROGRAM_FILE_HEADER || bytes.readUInt32LE(0) !== PROGRAM_FILE_MAGIC)
    throw new Error("Not a Skia program file");
  const programs: { key: Buffer; data: Buffer }[] = [];
  let at = PROGRAM_FILE_HEADER;
  while (at < bytes.length) {
    const key = at + 12;
    const data = key + bytes.readUInt32LE(at);
    const end = data + bytes.readUInt32LE(at + 4);
    if (end > bytes.length) throw new Error("A program file ends inside a record");
    const program = { key: bytes.subarray(key, data), data: bytes.subarray(data, end) };
    if (programChecksum(program.key, program.data) !== bytes.readUInt32LE(at + 8))
      throw new Error("A program file holds a damaged record");
    programs.push(program);
    at = end;
  }
  return {
    format: bytes.readUInt32LE(4),
    milestone: bytes.readUInt32LE(8),
    revision: bytes.readUInt32LE(12),
    programs,
  };
}

/** `file` with each program's data changed by `edit`, its checksum right. */
export function editPrograms(file: Buffer, edit: (data: Buffer) => Buffer): Buffer {
  return Buffer.concat([
    file.subarray(0, PROGRAM_FILE_HEADER),
    ...readProgramFile(file).programs.map(({ key, data }) => record(key, edit(data))),
  ]);
}

/** The files' programs as one file, each once, in the order given. */
export function mergeProgramFiles(files: readonly Buffer[]): Buffer {
  const [first] = files;
  if (!first) throw new Error("No program file given");
  const header = first.subarray(0, PROGRAM_FILE_HEADER);
  const seen = new Set<string>();
  const parts: Buffer[] = [header];
  for (const bytes of files) {
    if (!bytes.subarray(0, PROGRAM_FILE_HEADER).equals(header))
      throw new Error("The program files come from different Skia builds");
    for (const { key, data } of readProgramFile(bytes).programs) {
      const id = key.toString("base64");
      if (seen.has(id)) continue;
      seen.add(id);
      parts.push(record(key, data));
    }
  }
  return Buffer.concat(parts);
}

if (import.meta.main) {
  const files = process.argv.slice(2);
  const seed = mergeProgramFiles(files.map((path) => readFileSync(path)));
  writeFileSync(join(fileURLToPath(new URL("../../", import.meta.url)), PROGRAM_SEED), seed);
  console.log(
    `[program-seed] ${String(readProgramFile(seed).programs.length)} programs, ${String(seed.length)} bytes`,
  );
}
