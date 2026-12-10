// Optional worker-side transport for sdk/system/documents.ts (#2703).
// Proxies chooseDocument and launchDocumentDialog to main while keeping
// `documentCfg.open(path)` invoked back in the app worker.

import type { Window } from "../../../gui/toolkit.ts";
import type { DocumentCfg } from "../model.ts";

export interface DocumentDialogTransportOptions {
  readonly parent?: Window | null;
  readonly signal?: AbortSignal;
  readonly tab?: "new" | "open";
}

export interface DocumentsWorkerTransport {
  chooseDocument(
    documentCfg: DocumentCfg,
    options?: DocumentDialogTransportOptions,
  ): Promise<boolean>;
  launchDocumentDialog(
    app: string,
    documentCfg: DocumentCfg,
    options?: Pick<DocumentDialogTransportOptions, "tab">,
  ): Promise<boolean>;
}

let transport: DocumentsWorkerTransport | null = null;

export function setDocumentsWorkerTransport(next: DocumentsWorkerTransport | null): () => void {
  transport = next;
  return () => {
    if (transport === next) transport = null;
  };
}

export function documentsWorkerTransport(): DocumentsWorkerTransport | null {
  return transport;
}
