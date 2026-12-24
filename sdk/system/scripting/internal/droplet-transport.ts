// Optional worker-side transport for sdk/wren/droplets.ts (#2703).
// Lives in sdk/system so app workers can bind it without importing sdk/wren.

import type { ProgramSource } from "../../program/internal/program.ts";

export interface DropletWorkerTransport {
  saveAsDroplet(inode: string): Promise<string>;
  noteScriptEdited(
    fileId: string,
    from: string,
    to: string,
    libraries: Readonly<Record<string, string>>,
  ): Promise<void>;
  noteAppMade(
    id: string,
    project: string,
    libraries: Readonly<Record<string, string>>,
    from: ProgramSource,
  ): Promise<void>;
  wasWrittenHere(source: ProgramSource): Promise<boolean>;
}

let transport: DropletWorkerTransport | null = null;

export function setDropletWorkerTransport(next: DropletWorkerTransport | null): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function dropletWorkerTransport(): DropletWorkerTransport | null {
  return transport;
}
