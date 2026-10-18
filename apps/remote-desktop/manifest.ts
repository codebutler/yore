export const manifest = {
  label: "Remote Desktop",
  kind: "app",
  category: "internet",
  icon: "px-monitor",
  description: "View another Yore desktop over YoreNet.",
  keywords: ["remote", "desktop", "screen", "yorenet", "sharing"],
  module: () => import("./index.ts"),
};
