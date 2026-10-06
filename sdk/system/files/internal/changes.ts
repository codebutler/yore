// Backend observations are routed to the selected instance's shared watch policy.
import { invalidateFileSystem } from "./files-binding.ts";
import type { FileChange } from "../../files.ts";
export function invalidate(path: string, extra: Omit<FileChange, "path"> = {}): void {
  invalidateFileSystem(path, extra);
}
