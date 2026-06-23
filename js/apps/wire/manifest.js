export const manifest = {
  label: "Wire",
  kind: "app",
  category: "internet",
  icon: "px-lime",
  description: "P2P chat with named channels.",
  keywords: ["chat", "irc", "channels", "rooms", "p2p", "messaging", "talk", "discord", "slack"],
  help: "js/apps/wire/help.md",
  module: () => import("./index.js"),
};
