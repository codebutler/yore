// A folder of the user's that nobody else on the computer looks into.
import { chmodSync, mkdirSync } from "node:fs";

/** Makes `path`, or closes one that is there. */
export function privateFolder(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  try {
    chmodSync(path, 0o700);
  } catch {
    // Another's, or on a drive that keeps no modes: the files have their own.
  }
}
