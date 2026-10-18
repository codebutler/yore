// Browser realization of local file selection, download, and file changes.
import { pickLocalFile } from "./renderer/dom/file-picker-peer.ts";
import type { FileHost } from "./files.ts";

export const browserFileHost: FileHost = {
  pickLocalFile,
  canPickHostDirectory: () => typeof window !== "undefined" && "showDirectoryPicker" in window,
  downloadUrl(url, filename) {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    anchor.rel = "noopener";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  },
  openFileChangeChannel: () =>
    typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("yore-vfs"),
};
