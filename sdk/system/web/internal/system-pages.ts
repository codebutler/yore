// Web pages the system ships, listed read-only under /System/Web. Each is a
// `webpage` entry whose HTML is a bundled static asset (`file`), so Surf
// opens it as file:///System/Web/<name> through the local gateway: offline,
// with no peer, and nothing the user can edit or lose. The desktop's
// "Welcome to YoreNet" icon (shell/system-defaults.ts) is an alias to the
// first one.
import type { FileEntry } from "../../files/internal/entries.ts";

export const WELCOME_TO_YORENET_PATH = "/System/Web/Welcome to YoreNet.html";

export function systemWebPages(): FileEntry[] {
  return [
    {
      type: "webpage",
      name: "Welcome to YoreNet.html",
      path: WELCOME_TO_YORENET_PATH,
      title: "Welcome to YoreNet",
      file: "web/welcome-to-yorenet.html",
      mime: "text/html",
      icon: { base: "px-modem" },
    },
  ];
}
