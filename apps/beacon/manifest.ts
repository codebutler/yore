import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Beacon",
  kind: "app",
  category: "internet",
  icon: "px-rss-square",
  description: "Feed reader — follow people's YoreNet feeds and RSS feeds, publish your own.",
  credits: [CREDITS.marked, CREDITS.trystero],
  keywords: ["rss", "news", "feed", "reader", "subscribe", "blog", "devlog", "posts", "beacon"],
  help: "apps/beacon/help.md",
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
};
