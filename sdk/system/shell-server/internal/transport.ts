// Remote Shell Server transport installed inside an isolated app worker realm (#2703).

export interface ShellServerWorkerTransport {
  forgetPeer(pubkey: string): boolean;
}

let transport: ShellServerWorkerTransport | null = null;

export function setShellServerWorkerTransport(next: ShellServerWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function shellServerWorkerTransport(): ShellServerWorkerTransport | null {
  return transport;
}
