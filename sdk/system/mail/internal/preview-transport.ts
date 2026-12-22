// Remote Mail preview transport installed inside an isolated app worker realm
// (#2703), plus the main-thread remote-provider registry so a worker app (such
// as Calendar) can render custom-kind preview widgets into Mail whether Mail is
// on main or in its own worker.

import type { Box } from "../../../gui/toolkit.ts";
import type { WidgetNode } from "../../../gui/widget-kernel.ts";

/** Worker-side transport: registers this worker's kinds with main, loads remote
 *  preview owners via main, and asks main to mount a foreign preview inside a
 *  slot node in this worker's tree. */
export interface MailPreviewWorkerTransport {
  register(kind: string): void;
  /** Loads, on the main thread, whatever draws letters of `kind`. */
  ensureOwner(kind: string): Promise<void>;
  mount(host: Box, kind: string, envelope: unknown): Promise<(() => void) | null>;
}

/** Main-side handle for a preview kind owned by an app worker. */
export interface MainWorkerPreviewProvider {
  mount(slot: WidgetNode, kind: string, envelope: unknown): () => void;
}

let workerTransport: MailPreviewWorkerTransport | null = null;
const mainWorkerProviders = new Map<string, MainWorkerPreviewProvider>();

export function setMailPreviewWorkerTransport(next: MailPreviewWorkerTransport): () => void {
  workerTransport = next;
  return () => {
    if (workerTransport === next) workerTransport = null;
  };
}

export function mailPreviewWorkerTransport(): MailPreviewWorkerTransport | null {
  return workerTransport;
}

export function registerMainWorkerPreviewProvider(
  kind: string,
  provider: MainWorkerPreviewProvider,
): () => void {
  mainWorkerProviders.set(kind, provider);
  return () => {
    if (mainWorkerProviders.get(kind) === provider) mainWorkerProviders.delete(kind);
  };
}

export function mainWorkerPreviewProvider(kind: string): MainWorkerPreviewProvider | undefined {
  return mainWorkerProviders.get(kind);
}
