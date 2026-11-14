import { encodeTransferZip } from "./transfer-zip.ts";
import type { FileDragEntry } from "../../../platform/renderer/file-transfer-contract.ts";

const scope = globalThis as unknown as {
  onmessage: (event: MessageEvent<readonly FileDragEntry[]>) => void;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};
scope.onmessage = (event) => {
  void encodeTransferZip(event.data).then(
    (file) => {
      scope.postMessage({ file }, [file.bytes.buffer as ArrayBuffer]);
    },
    (error: unknown) => {
      scope.postMessage({ error: error instanceof Error ? error.message : String(error) });
    },
  );
};
