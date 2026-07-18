export const manifest = {
  label: "Weave",
  kind: "app",
  category: "studio",
  icon: "px-edit", // launcher glyph (Surf is px-globe; keep distinct)
  fileIcon: "px-file-text",
  description: "Build your web site.",
  help: "js/apps/weave/help.md",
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
  ],
  module: () => import("./index.ts"),
};
