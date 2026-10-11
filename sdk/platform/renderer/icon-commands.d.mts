export function decodeIconCommands(source: string): { viewBox: string; paths: string[] };
export function paintIconCommands(
  commands: { viewBox: string; paths: readonly string[] },
  canvas: {
    save(): unknown;
    restore(): unknown;
    translate(x: number, y: number): unknown;
    scale(x: number, y: number): unknown;
  },
  box: { left: number; top: number; width: number; height: number },
  fillPath: (source: string) => void,
  pixelsPerUnitX?: number,
  pixelsPerUnitY?: number,
): void;
