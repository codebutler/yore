import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Sync",
  kind: "app",
  category: "setting",
  icon: "px-sync",
  scheme: "sync",
  description: "Synced folders over YoreNet.",
  credits: [CREDITS.trystero, CREDITS.yjs],
  keywords: ["sync", "folder", "dropbox", "settings", "yorenet", "p2p", "share"],
  help: "apps/settings-sync/help.md",
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
};
