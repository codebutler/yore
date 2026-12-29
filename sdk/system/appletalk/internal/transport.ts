// Remote AppleTalk transport installed inside an isolated app worker realm (#2703).

export interface AppleTalkWorkerTransport {
  confirmMacWritesStop(action: string): Promise<boolean>;
  storeMacWrites(): Promise<void>;
}

let transport: AppleTalkWorkerTransport | null = null;

export function setAppleTalkWorkerTransport(next: AppleTalkWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function appleTalkWorkerTransport(): AppleTalkWorkerTransport | null {
  return transport;
}
