// The kernel's switch for the computer's radios (`/dev/rfkill`), which the
// user at the screen may use.
import { closeSync, openSync, writeSync } from "node:fs";

const BLUETOOTH = 2;
const CHANGE_ALL = 3;

/** Lets the Bluetooth radio send again. What a switch on the computer's case
 *  holds off stays off. */
export function unblockBluetooth(device = "/dev/rfkill"): void {
  // struct rfkill_event: which one (any), its kind, what to do, soft, hard.
  const event = Uint8Array.of(0, 0, 0, 0, BLUETOOTH, CHANGE_ALL, 0, 0);
  const file = openSync(device, "r+");
  try {
    writeSync(file, event);
  } finally {
    closeSync(file);
  }
}
