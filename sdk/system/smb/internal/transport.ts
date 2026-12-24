// Remote SMB transport installed inside an isolated app worker realm (#2703).

export interface SmbWorkerTransport {
  confirmSmbWritesStop(action: string): Promise<boolean>;
  storeSmbWrites(): Promise<void>;
}

let transport: SmbWorkerTransport | null = null;

export function setSmbWorkerTransport(next: SmbWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function smbWorkerTransport(): SmbWorkerTransport | null {
  return transport;
}
