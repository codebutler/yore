export const manifest = {
  label: "Surf",
  kind: "app",
  category: "internet",
  icon: "px-globe", // launcher glyph
  fileIcon: "px-file-text", // page-file glyph
  description: "Browse YoreNet, local documents, and the web.",
  keywords: ["browser", "web", "internet", "url", "website", "surf"],
  opens: ["webpage"],
  // Browse YoreNet — protocol is yore:// (app id stays "surf").
  schemes: ["yore"],
  help: "apps/surf/help.md",
  module: () => import("./index.ts"),

  // The sole browser engine; installed on demand at first navigation.
  packages: ["gecko"],

  // Scriptable surface — see docs/cross-app-scripting.md §7. Navigation
  // verbs act on the frontmost Surf window; `open` reuses it (or opens a
  // fresh window when none is up).
  verbs: {
    open: {
      description:
        "Navigate to a URL — yore://<host>/<path>, file:///Home/…, http(s)://, or a bare server name.",
      args: { url: { type: "string" } },
    },
    currentUrl: {
      description: "Return the frontmost window's current URL (null on the blank page).",
      args: {},
      returns: { type: "string" },
      raises: false, // read-only query — don't raise the window (issue #440)
    },
    back: {
      description: "Go back one entry in the frontmost window's history.",
      args: {},
    },
    forward: {
      description: "Go forward one entry in the frontmost window's history.",
      args: {},
    },
    reload: {
      description: "Reload the frontmost window's current page.",
      args: {},
    },
  },
};
