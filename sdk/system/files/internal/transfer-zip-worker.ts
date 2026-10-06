import { encodeTransferZip } from "./transfer-zip.ts";
import type { FileDragExport } from "../../../platform/renderer/file-transfer-contract.ts";

const scope = globalThis as unknown as {
  onmessage: (event: MessageEvent<readonly FileDragExport[]>) => void;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};
scope.onmessage = (event) => {
  void encodeTransferZip(event.data).then(
    (file) => scope.postMessage({ file }, [file.bytes.buffer as ArrayBuffer]),
    (error) => scope.postMessage({ error: error instanceof Error ? error.message : String(error) }),
  );
};
