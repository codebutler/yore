export const manifest = {
  label: "Composer",
  kind: "app",
  category: "internet",
  icon: "px-edit", // launcher glyph (Surf is px-globe; keep distinct)
  fileIcon: "px-file-text",
  description: "Build your web site.",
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
  module: () => import("./index.js"),
};
