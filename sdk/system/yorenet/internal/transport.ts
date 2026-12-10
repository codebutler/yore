// Remote YoreNet fabric transport installed inside an isolated app worker realm (#2703).

export interface YoreNetWorkerTransport {
  ensureOnline(): Promise<void>;
  disconnect(): Promise<void>;
  getRelayCount(): number;
  noteActivity(direction?: string): void;
}

let transport: YoreNetWorkerTransport | null = null;

export function setYoreNetWorkerTransport(next: YoreNetWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function yoreNetWorkerTransport(): YoreNetWorkerTransport | null {
  return transport;
}
