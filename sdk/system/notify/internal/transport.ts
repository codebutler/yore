// Who shows this realm's notices, when that is not its own desktop's toasts
// (drawn.ts): inside an isolated app worker, main (#2703); in a packaged app,
// its window once it has one.

import type { NotifyOptions, ProgressNotifyOptions, ProgressUpdate } from "../../notify.ts";

export interface RemoteNotificationHandle {
  dismiss(): void;
}

export interface RemoteProgressNotificationHandle {
  update(progress: ProgressUpdate): void;
  done(text?: string): void;
  dismiss(): void;
}

export interface NotifyWorkerTransport {
  show(
    text: string,
    opts: NotifyOptions,
    onAction?: (label: string) => void,
  ): RemoteNotificationHandle;
  progress(
    text: string,
    opts: ProgressNotifyOptions,
    onAction?: (label: string) => void,
  ): RemoteProgressNotificationHandle;
}

let transport: NotifyWorkerTransport | null = null;

/** Has `next` show this realm's notices from now on. */
export function setNotifyWorkerTransport(next: NotifyWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

/** Who shows them, or null: this desktop, as toasts. */
export function notifyWorkerTransport(): NotifyWorkerTransport | null {
  return transport;
}
