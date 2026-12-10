// Remote Notify transport installed inside an isolated app worker realm
// (#2703). On the main thread this stays null and notify.ts builds desktop
// toasts directly; inside a worker it forwards notifications to main.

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

/** Install the remote notify transport for an app worker realm. */
export function setNotifyWorkerTransport(next: NotifyWorkerTransport): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

/** The active remote notify transport, or null on the main thread. */
export function notifyWorkerTransport(): NotifyWorkerTransport | null {
  return transport;
}
