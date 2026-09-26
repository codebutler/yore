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
