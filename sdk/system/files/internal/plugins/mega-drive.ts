import type { Inspection } from "../plugins.ts";

// Mega Drive / Genesis ROMs identify themselves at the start of the cartridge
// header. This format knowledge belongs to detection, not the file opener.
const SIGNATURE_OFFSET = 0x100;
const SIGNATURE_LENGTH = 16;
const dec = new TextDecoder("ascii");

export function isMegaDriveRom(head: Uint8Array | null | undefined): boolean {
  if (!head || head.length < SIGNATURE_OFFSET + SIGNATURE_LENGTH) return false;
  const signature = dec.decode(
    head.subarray(SIGNATURE_OFFSET, SIGNATURE_OFFSET + SIGNATURE_LENGTH),
  );
  return signature.startsWith("SEGA MEGA DRIVE") || signature.startsWith("SEGA GENESIS");
}

export async function inspect(
  entry: { path?: string | null },
  io: { readHead(path: string, n?: number): Promise<Uint8Array | null> },
): Promise<Inspection | null> {
  if (!entry.path || !isMegaDriveRom(await io.readHead(entry.path, 0x120))) return null;
  return {
    mime: "application/x-sega-mega-drive-rom",
    description: "Sega Mega Drive / Genesis ROM",
    kind: null,
    openWith: "retro",
  };
}
