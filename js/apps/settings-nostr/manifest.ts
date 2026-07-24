export const manifest = {
  label: "Nostr",
  kind: "app",
  category: "setting",
  icon: "px-at-sign",
  description: "Nostr identity, Blossom media uploads, and relay preferences.",
  keywords: ["nostr", "settings", "blossom", "npub", "relay", "upload", "media", "ndk"],
  help: "js/apps/settings-nostr/help.md",
  module: () => import("./index.ts"),
};
