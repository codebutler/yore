export const manifest = {
  label: "Chirp",
  kind: "app",
  category: "internet",
  icon: "px-twitter",
  description: "P2P microblog — post notes, follow people.",
  keywords: ["twitter", "microblog", "feed", "social", "posts", "follow", "tweet", "chirp"],
  help: "js/apps/chirp/help.md",
  module: () => import("./index.js"),
};
