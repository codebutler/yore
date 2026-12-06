import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Spin",
  // Renamed from Weave: old `/Apps/Studio/Weave.app` aliases + Quick Launch pins
  // keep resolving. See `formerLabels` on AppManifest + `appEntries()`.
  formerLabels: ["Weave"],
  // Every app id implicitly claims a scheme, so the rename moved `weave:` to
  // `spin:`. Keep the old one opening the app.
  schemes: ["weave"],
  kind: "app",
  category: "studio",
  icon: "px-spin-web", // corner spider web — you Spin the web, others Surf it (px-globe)
  fileIcon: "px-file-text",
  description: "Build your web site.",
  credits: [CREDITS.marked],
  help: "apps/spin/help.md",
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
