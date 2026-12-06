import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Surf",
  kind: "app",
  category: "internet",
  icon: "px-globe", // launcher glyph
  fileIcon: "px-file-text", // page-file glyph
  description: "Browse YoreNet, local documents, and the web.",
  credits: [CREDITS.gecko, CREDITS.wispJs, CREDITS.zstddec],
  keywords: ["browser", "web", "internet", "url", "website", "surf"],
  packages: ["gecko"],
  opens: ["webpage"],
  // All web links stay inside Surf (app id stays "surf").
  schemes: ["yore", "http", "https"],
  help: "apps/surf/help.md",
  module: () => import("./index.ts"),

  // Scriptable surface — see docs/cross-app-scripting.md §7. Navigation
  // verbs act on the tab in front of the frontmost Surf window; `open`
  // navigates that tab (or opens a fresh window when none is up).
  verbs: {
    open: {
      description:
        "Navigate the front tab to a web address, yore://<host>/<path>, file:///Home/…, or a bare server name.",
      args: { url: { type: "string" } },
    },
    currentUrl: {
      description: "Return the front tab's current URL (null on the blank page).",
      args: {},
      returns: { type: "string" },
      raises: false, // read-only query — don't raise the window (issue #440)
    },
    back: {
      description: "Go back one entry in the front tab's history.",
      args: {},
    },
    forward: {
      description: "Go forward one entry in the front tab's history.",
      args: {},
    },
    reload: {
      description: "Reload the front tab's page.",
      args: {},
    },
  },
};
