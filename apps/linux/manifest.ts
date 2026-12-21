import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Linux",
  kind: "app",
  category: "legacy",
  icon: "px-linux",
  description: "Boot Debian (aarch64) or use nix-wasm in MMU or NOMMU mode.",
  credits: [
    CREDITS.linuxWasm,
    CREDITS.unkernel,
    CREDITS.wland,
    CREDITS.virglrenderer,
    CREDITS.greenfield,
    CREDITS.busybox,
    CREDITS.fzstd,
  ],
  keywords: ["linux", "kernel", "busybox", "shell", "9p", "unix", "wasm", "terminal"],
  help: "apps/linux/help.md",
  packages: ["linux", "linux-debian"],
  module: () => import("./index.ts"),
};
