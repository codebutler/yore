// Optional worker-side transport for sdk/system/clipboard.ts (#2703).
// Routes copyText() to main so portable-link wrapping, lastCopied mirror, and
// copy listeners run in the desktop host.

export interface ClipboardWorkerTransport {
  copyText(text: string): Promise<void>;
}

let transport: ClipboardWorkerTransport | null = null;

export function setClipboardWorkerTransport(next: ClipboardWorkerTransport | null): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function clipboardWorkerTransport(): ClipboardWorkerTransport | null {
  return transport;
}
