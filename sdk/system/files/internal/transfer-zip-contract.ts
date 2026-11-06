import type {
  FileDragEntry,
  FileDragExport,
} from "../../../platform/renderer/file-transfer-contract.ts";

export type TransferZipRequest = readonly FileDragEntry[];
/** A fresh archive allocation, transferable without borrowing caller bytes. */
export interface TransferZipFile extends FileDragExport {
  readonly bytes: Uint8Array<ArrayBuffer>;
}
export type TransferZipReply = { readonly file: TransferZipFile } | { readonly error: string };
