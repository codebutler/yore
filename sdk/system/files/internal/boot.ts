// Browser startup uses the same filesystem initialization as native composition.
import { fileOperation } from "./files-binding.ts";
export function init(): Promise<void> {
  return fileOperation("init")();
}
