// Remote Typography transport installed inside an isolated app worker realm
// (#2703). Forwards system monospace/code font and size changes to the main
// thread so DOM CSS variables and Skia font stacks update live across all windows.

import type { MonoFontId } from "../../../platform/mono-font-options.ts";

export interface TypographyWorkerTransport {
  setSystemMonoFont(id: MonoFontId): Promise<void>;
  setSystemCodeFont(id: MonoFontId): Promise<void>;
  setSystemMonoSize(size: number): Promise<void>;
  setSystemCodeSize(size: number): Promise<void>;
}

let transport: TypographyWorkerTransport | null = null;

export function setTypographyWorkerTransport(next: TypographyWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function typographyWorkerTransport(): TypographyWorkerTransport | null {
  return transport;
}
