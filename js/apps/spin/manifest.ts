export const manifest = {
  label: "Spin",
  kind: "app",
  category: "studio",
  icon: "px-spin-web", // corner spider web — you Spin the web, others Surf it (px-globe)
  fileIcon: "px-file-text",
  description: "Build your web site.",
  help: "js/apps/spin/help.md",
  keywords: [
    "web",
    "site",
    "website",
    "editor",
    "homepage",
    "page",
    "publish",
    "compose",
    "author",
    "weave", // former name — keep Start-menu search finding it
  ],
  module: () => import("./index.ts"),
};
