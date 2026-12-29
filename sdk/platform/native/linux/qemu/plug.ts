// A port in the machines' network for an emulator that runs in Yore: its frames
// come and go through an interface of its own, as QEMU's do.
import { closeSync, writeSync } from "node:fs";
import type { MachineWire } from "../../../machine-host.ts";
import type { OwnedWorker } from "../../../worker-host.ts";
import type { MachineNetwork } from "./network.ts";

/** An Ethernet frame without its checksum, and where the sender stands in it. */
const [SHORTEST, LONGEST, SENDER] = [14, 1514, 6];

/** Whether a frame says it is from `address`, as numbers. */
export const isFrom = (frame: Uint8Array, address: readonly number[]): boolean =>
  frame.length >= SHORTEST &&
  frame.length <= LONGEST &&
  address.every((byte, i) => frame[SENDER + i] === byte);

export async function plugIn(
  network: MachineNetwork,
  worker: () => OwnedWorker,
  plug: {
    readonly id: string;
    readonly address: string;
    heard(frame: Uint8Array): void;
  },
): Promise<MachineWire> {
  const address = plug.address.split(":").map((byte) => Number.parseInt(byte, 16));
  if (address.length !== 6 || address.some(Number.isNaN))
    throw new Error(`${plug.address} is no network card's address`);
  const port = await network.attach(plug.id);
  const hearing = worker();
  let isIn = true;
  hearing.worker.onmessage = ({ data }: MessageEvent<Uint8Array | null>) => {
    if (data === null) {
      // The interface went, and nobody reads it any more.
      isIn = false;
      closeSync(port.file);
      void hearing.dispose();
    } else if (isIn) plug.heard(data);
  };
  hearing.worker.postMessage(port.file);
  return {
    send(frame) {
      if (!isIn || !isFrom(frame, address)) return;
      try {
        writeSync(port.file, frame);
      } catch {
        // A network may lose a frame.
      }
    },
    unplug() {
      isIn = false;
      port.release();
    },
  };
}
