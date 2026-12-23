// pe.ts — pure executable-header sniffing (bun-tested leaf, no DOM/VFS).
// Wine claims .exe by extension, but the extension can't say whether the
// program is Win32 (PE) or Win16 (NE) — both of which berrry-wine runs — or
// plain DOS (MZ-only, or an OS/2 LE — DOSBox territory). Answered from the
// bytes: every exe starts with the MZ stub; a Windows one carries a "PE\0\0"
// or "NE" signature at the e_lfanew offset.

export type ExeKind = "pe" | "ne" | "dos" | "unknown";

function readU32(bytes: Uint8Array, off: number): number {
  if (off + 4 > bytes.length) return 0;
  return new DataView(bytes.buffer, bytes.byteOffset + off, 4).getUint32(0, true);
}

/** Whether a file is a program or a library, whatever it is called. */
export function isCode(bytes: Uint8Array): boolean {
  return bytes[0] === 0x4d && bytes[1] === 0x5a; // "MZ"
}

export function sniffExeKind(bytes: Uint8Array): ExeKind {
  if (bytes.length < 0x40 || !isCode(bytes)) return "unknown";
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
  if (eLfanew >= 0x40 && eLfanew + 2 <= bytes.length) {
    if (bytes[eLfanew] === 0x4e && bytes[eLfanew + 1] === 0x45) return "ne"; // "NE"
  }
  // Plain DOS MZ, or an LE/LX (OS/2, VxD) header — route to DOSBox.
  return "dos";
}
