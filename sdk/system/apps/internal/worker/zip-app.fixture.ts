import { transferZip } from "../../../files/internal/transfer-zip.ts";
import { transferZipWorkers } from "../../../files/internal/transfer-zip-worker-factory.ts";

export function create() {
  const bytes = new Uint8Array([0, 255, 128, 3]);
  return {
    show() {},
    hide() {},
    isVisible: () => false,
    onQuit() {},
    zipBound: () => transferZipWorkers.bound(),
    async zip() {
      const archive = await transferZip([
        { name: "é.bin", mime: "application/octet-stream", bytes },
        { name: "空", children: [] },
      ]);
      return btoa(String.fromCharCode(...archive.bytes));
    },
    original: () => Array.from(bytes),
  };
}
