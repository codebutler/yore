import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Terminal",
  kind: "app",
  category: "system",
  icon: "px-terminal",
  description: "A real terminal — BusyBox ash running wasm coreutils over the VFS.",
  credits: [
    CREDITS.ghostty,
    CREDITS.xterm,
    CREDITS.busybox,
    CREDITS.uutilsCoreutils,
    CREDITS.vim,
    CREDITS.curlWasi,
    CREDITS.fileLibmagic,
    CREDITS.viu,
    CREDITS.browserWasiShim,
    CREDITS.sshClient,
  ],
  keywords: ["terminal", "shell", "cli", "bash", "console", "command", "prompt"],
  module: () => import("./index.ts"),
};
