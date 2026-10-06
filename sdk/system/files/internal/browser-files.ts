import { browserFileSystem } from "./browser-file-operations.ts";
import { applicationVfs } from "./vfs-instance.ts";

/** Browser composition supplies the same application capability as every host. */
export const vfs = applicationVfs(browserFileSystem);
