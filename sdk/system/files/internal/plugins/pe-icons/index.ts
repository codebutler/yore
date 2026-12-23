// pe-icons VFS plugin — heavy half (cheap matchers live in
// sdk/system/files/internal/plugins.ts). A pure-inspect plugin: Windows executables
// (.exe/.dll/.scr) and standalone .ico files show their REAL embedded
// icon in Filer/Desktop/Quick Look via the detection chain's raster
// glyph channel. No foldIngest, no openWith — Wine's manifest already
// owns .exe/.scr routing. DOM-free and VFS-free; bun-importable.

import type { Inspection } from "../../plugins.ts";
import { peIcon, peInfo, decodeIcoFile, type RgbaImage } from "./pe-resources.ts";

const MACHINES: Partial<Record<number, string>> = {
  0x014c: "x86",
  0x8664: "x86-64",
  0x01c0: "ARM",
  0xaa64: "ARM64",
  0x0200: "Itanium",
};

const SUBSYSTEMS: Partial<Record<number, string>> = {
  1: "Native",
  2: "Windows GUI",
  3: "Windows console",
  5: "OS/2 console",
  7: "POSIX console",
  9: "Windows CE GUI",
};

interface InspectIo {
  readBlob(path: string): Promise<Blob | null>;
}

interface VfsEntryish {
  path?: string | null;
  name?: string;
  origName?: string;
  size?: number;
}

function entryName(entry: VfsEntryish): string {
  return (entry.origName || entry.name || "").toLowerCase();
}

async function iconGlyph(
  decoded: { png: Uint8Array } | { image: RgbaImage } | null,
): Promise<{ fileImg: string } | null> {
  if (!decoded) return null;
  if ("png" in decoded) {
    let bin = "";
    for (let i = 0; i < decoded.png.length; i++) {
      const byte = decoded.png[i];
      if (byte === undefined) throw new RangeError("Invalid PNG byte index");
      bin += String.fromCharCode(byte);
    }
    return { fileImg: "data:image/png;base64," + btoa(bin) };
  }
  const { rgbaToDataUrl } = await import("../icon-encode.ts");
  const url = await rgbaToDataUrl(decoded.image.rgba, decoded.image.width, decoded.image.height);
  return url ? { fileImg: url } : null;
}

/** A program is read whole for its icon; one larger (an installer that holds
 *  what it installs) keeps its glyph. */
const MAX_PROGRAM_BYTES = 100 * 1024 * 1024;

/** Provider hook for type-detect.js's chain. */
export async function inspect(entry: VfsEntryish, io: InspectIo): Promise<Inspection | null> {
  const name = entryName(entry);
  if (!entry.path) return null;

  if (name.endsWith(".ico")) {
    const blob = await io.readBlob(entry.path);
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const icon = await iconGlyph(decodeIcoFile(bytes));
    if (!icon) return null;
    return { mime: "image/vnd.microsoft.icon", kind: "image", description: "Windows icon", icon };
  }

  if (/\.(exe|dll|scr)$/.test(name) && (entry.size ?? 0) <= MAX_PROGRAM_BYTES) {
    const blob = await io.readBlob(entry.path);
    if (!blob) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const info = peInfo(bytes);
    if (!info) return null; // not a PE (NE/MZ-only, corrupt) — libmagic's turn
    const fields: Record<string, string> = {
      Machine: MACHINES[info.machine] || `0x${info.machine.toString(16)}`,
      Subsystem: SUBSYSTEMS[info.subsystem] || String(info.subsystem),
      Linker: `${String(info.linkerMajor)}.${String(info.linkerMinor)}`,
    };
    const icon = await iconGlyph(peIcon(bytes)).catch(() => null);
    return {
      mime: "application/vnd.microsoft.portable-executable",
      description: `Windows ${SUBSYSTEMS[info.subsystem] === "Windows console" ? "console " : ""}executable (${MACHINES[info.machine] || "PE"})`,
      icon,
      section: { title: "Windows Executable", fields },
    };
  }

  return null;
}
