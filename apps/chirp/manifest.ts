import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Chirp",
  kind: "app",
  category: "internet",
  icon: "px-twitter",
  description: "Nostr microblog — notes, follows, DMs, media via relays.",
  credits: [CREDITS.ndk, CREDITS.nostrTools, CREDITS.nobleSecp],
  keywords: [
    "twitter",
    "microblog",
    "feed",
    "social",
    "posts",
    "follow",
    "tweet",
    "chirp",
    "nostr",
    "npub",
  ],
  help: "apps/chirp/help.md",
  schemes: ["nostr"],
  module: () => import("./index.ts"),
};
