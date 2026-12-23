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
  // The page its first bookmark opens.
  content: ["web/welcome-to-yorenet.html"],
  packages: ["gecko"],
  // There the engine is WebKit, a package of the system's.
  onLinux: { credits: [CREDITS.webkit], packages: [] },
  opens: ["webpage"],
  // All web links stay inside Surf (app id stays "surf").
  schemes: ["yore", "http", "https"],
  help: "apps/surf/help.md",
  module: () => import("./index.ts"),

  // Scriptable surface — see docs/app-isolation.md §4. Navigation verbs act on
  // the tab in front of the frontmost Surf window; `open` navigates that tab,
  // `openTab` opens a new tab in the frontmost window, and `openWindow` opens a
  // new window.
  scripting: () => import("./scripting.ts"),
  verbs: {
    open: {
      description:
        "Navigate the front tab to a web address, yore://<host>/<path>, file:///Home/…, or a bare server name.",
      args: { url: { type: "string" } },
    },
    openTab: {
      description:
        "Open a URL in a new tab of the frontmost Surf window (or a new window when none is open).",
      args: { url: { type: "string" } },
    },
    openWindow: {
      description: "Open a new Surf window, optionally navigated to a URL.",
      args: { url: { type: "string", optional: true } },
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
