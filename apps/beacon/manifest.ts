export const manifest = {
  label: "Beacon",
  kind: "app",
  category: "internet",
  icon: "px-rss-square",
  description: "Feed reader — follow people's YoreNet feeds and RSS feeds, publish your own.",
  keywords: ["rss", "news", "feed", "reader", "subscribe", "blog", "devlog", "posts", "beacon"],
  help: "js/apps/beacon/help.md",
  module: () => import("./index.ts"),
};
