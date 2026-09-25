// pe.ts — pure executable-header sniffing (bun-tested leaf, no DOM/VFS).
// Wine claims .exe by extension, but the extension can't say whether the
// program is Win32 (PE — wine-assembly runs it) or DOS/Win16 (MZ-only or NE —
// DOSBox territory). Answered from the bytes: every exe starts with the MZ
// stub; a Win32 one carries a "PE\0\0" signature at the e_lfanew offset.

export type ExeKind = "pe" | "dos" | "unknown";

function readU32(bytes: Uint8Array, off: number): number {
  if (off + 4 > bytes.length) return 0;
  return (
    (bytes[off]! | (bytes[off + 1]! << 8) | (bytes[off + 2]! << 16) | (bytes[off + 3]! << 24)) >>> 0
  );
}

function readU16(bytes: Uint8Array, off: number): number {
  if (off + 2 > bytes.length) return 0;
  return (bytes[off]! | (bytes[off + 1]! << 8)) >>> 0;
}

export function sniffExeKind(bytes: Uint8Array): ExeKind {
  if (bytes.length < 0x40 || bytes[0] !== 0x4d || bytes[1] !== 0x5a) return "unknown"; // "MZ"
  const eLfanew = readU32(bytes, 0x3c);
  if (eLfanew >= 0x40 && eLfanew + 4 <= bytes.length) {
    if (
      bytes[eLfanew] === 0x50 && // "PE\0\0"
      bytes[eLfanew + 1] === 0x45 &&
      bytes[eLfanew + 2] === 0 &&
      bytes[eLfanew + 3] === 0
    ) {
      return "pe";
    }
  }
  // Plain DOS MZ, or an NE/LE (Win3.x / OS2) header — either way not a PE;
  // route to DOSBox rather than feed it to the Win32 interpreter.
  return "dos";
}

/**
 * DLL basenames from the PE import directory (lowercase). Empty when the
 * bytes aren't a PE or have no imports. Mirrors wine-assembly's
 * `DllLoader.detectRequiredDlls` so the BoxedWine zip path can resolve the
 * same VC6/MFC runtime set without loading the interpreter.
 */
export function detectRequiredDlls(exeBytes: Uint8Array): string[] {
  const names: string[] = [];
  if (sniffExeKind(exeBytes) !== "pe") return names;
  const peOff = readU32(exeBytes, 0x3c);
  // DataDirectory[1] (imports) is at optional-header + 8 + 8 = PE+120 for PE32
  // magic 0x10b; wine-assembly uses peOff+128 which is PE+24+104 — same for
  // PE32 (opt header starts at pe+24, Import RVA at +104 → pe+128).
  const importRva = readU32(exeBytes, peOff + 128);
  if (!importRva) return names;

  const numSec = readU16(exeBytes, peOff + 6);
  const optSize = readU16(exeBytes, peOff + 20);
  const secOff = peOff + 24 + optSize;
  const sections: Array<{ va: number; rawSize: number; rawPtr: number }> = [];
  for (let i = 0; i < numSec; i++) {
    const s = secOff + i * 40;
    sections.push({
      va: readU32(exeBytes, s + 12),
      rawSize: readU32(exeBytes, s + 16),
      rawPtr: readU32(exeBytes, s + 20),
    });
  }
  const rvaToFile = (rva: number): number | null => {
    for (const s of sections) {
      if (rva >= s.va && rva < s.va + s.rawSize) return s.rawPtr + (rva - s.va);
    }
    return null;
  };

  let descOff = rvaToFile(importRva);
  if (descOff === null) return names;
  while (descOff + 20 <= exeBytes.length) {
    const nameRva = readU32(exeBytes, descOff + 12);
    if (nameRva === 0 && readU32(exeBytes, descOff) === 0) break;
    const nameOff = rvaToFile(nameRva);
    if (nameOff !== null) {
      let name = "";
      for (let i = nameOff; i < exeBytes.length && exeBytes[i]; i++) {
        name += String.fromCharCode(exeBytes[i]!);
      }
      if (name) names.push(name.toLowerCase());
    }
    descOff += 20;
  }
  return names;
}
