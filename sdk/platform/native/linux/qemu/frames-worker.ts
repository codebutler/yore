// Hears an emulator's port on the machines' network (network.ts): each read of
// it is one Ethernet frame. It ends when the port is gone.
import { readSync } from "node:fs";
import { waitFor } from "../open-files.ts";

const scope = globalThis as unknown as {
  onmessage: ((event: { data: number }) => void) | null;
  postMessage(frame: Uint8Array | null, transfer?: readonly ArrayBuffer[]): void;
};
/** The longest frame there is, with room. */
const FRAME = 2048;

scope.onmessage = ({ data: file }) => {
  for (;;) {
    waitFor([file]);
    const frame = new Uint8Array(FRAME);
    let size = 0;
    try {
      size = readSync(file, frame);
    } catch {
      // The interface was taken away.
    }
    if (size <= 0) break;
    scope.postMessage(frame.subarray(0, size), [frame.buffer]);
  }
  scope.postMessage(null);
};
