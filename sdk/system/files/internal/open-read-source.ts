import { fileOperation } from "./files-binding.ts";

/** Internal byte source for consumers that must avoid eager mounted-file reads. */
export function openReadSource(path: string) {
  return fileOperation("openReadSource")(path);
}
