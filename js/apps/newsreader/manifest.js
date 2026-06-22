export const manifest = {
  label: "Newsreader",
  kind: "app",
  category: "internet",
  icon: "px-rss",
  description: "P2P feed reader — follow people's feeds, publish your own.",
  keywords: ["rss", "news", "feed", "reader", "subscribe", "blog", "posts", "newsreader"],
  module: () => import("./index.js"),
};
