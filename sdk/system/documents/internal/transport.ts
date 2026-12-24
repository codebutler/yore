// Optional worker-side transport for sdk/system/documents.ts (#2703).
// Proxies chooseDocument and launchDocumentDialog to main while keeping
// `documentCfg.open(path)` invoked back in the app worker.

import type { Window } from "../../../gui/toolkit.ts";
import type { SessionParticipant } from "../../files.ts";
import type { DocumentCfg } from "../model.ts";
import type { LastSaveOutcome } from "./last-save.ts";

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
  markDocumentEdited(win: Window): void;
  documentSaved(win: Window): void;
  /** Whether the window's file holds all that the window does. */
  changesSaved(win: Window, areSaved: boolean): void;
  documentSaveFailed(win: Window, error: unknown): void;
  /** The last save of a window whose app quits is over. */
  lastSaveOver(win: Window, name: string, outcome: LastSaveOutcome): void;
  noteDocumentParticipants(win: Window, people: readonly SessionParticipant[]): void;
  markRestoredEdited(
    documentCfg: Pick<DocumentCfg, "app" | "draftsFolder">,
    id: string,
    add: boolean,
  ): Promise<void>;
  nameDocumentVersion(win: Window, vid?: number, current?: string | null): Promise<void>;
  restoreDocumentVersion(win: Window, vid: number, ts: number, name?: string | null): Promise<void>;
  setDocumentHistoryHost(win: Window, show: (() => void) | null): void;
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
