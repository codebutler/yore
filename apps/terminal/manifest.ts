import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Terminal",
  kind: "app",
  category: "system",
  icon: "px-terminal",
  description: "A terminal, with tabs and split panes.",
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

  // Scriptable surface — see docs/app-isolation.md §4.
  scripting: () => import("./scripting.ts"),
  verbs: {
    openWith: {
      description:
        "Open a new Terminal window running the given shell provider (e.g. 'linux'), or the shell of the computer on YoreNet whose key is given ('remote').",
      args: {
        shell: { type: "string", optional: true },
        peer: { type: "string", optional: true },
      },
    },
  },
};
