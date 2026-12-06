import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Wire",
  kind: "app",
  category: "internet",
  icon: "px-lime",
  description: "YoreNet file sharing — search peers, share folders, and transfer files.",
  credits: [CREDITS.trystero],
  keywords: [
    "files",
    "sharing",
    "yorenet",
    "p2p",
    "download",
    "search",
    "napster",
    "peer",
    "transfer",
    "music",
  ],
  help: "apps/wire/help.md",
  module: () => import("./index.ts"),
};
