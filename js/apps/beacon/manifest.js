export const manifest = {
  label: "Beacon",
  kind: "app",
  category: "internet",
  icon: "px-rss",
  description: "P2P feed reader — follow people's feeds, publish your own.",
  keywords: ["rss", "news", "feed", "reader", "subscribe", "blog", "posts", "beacon"],
  help: "js/apps/beacon/help.md",
  module: () => import("./index.ts"),
};
