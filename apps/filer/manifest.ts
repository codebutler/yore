import { CREDITS } from "../../sdk/system/apps/credits.ts";

// Filer is a launchable System app. The desktop and Start menu's separate
// "Yore Computer" shortcuts still open the VFS root through Filer.
export const manifest = {
  label: "Filer",
  kind: "app",
  category: "system",
  icon: "px-folder",
  fileIcon: "px-folder", // folder-entry glyph
  description: "File browser for Yore.",
  credits: [CREDITS.fileLibmagic, CREDITS.nobleHashes],
  help: "apps/filer/help.md",
  keywords: ["files", "folders", "browser", "finder", "explorer", "pc", "filer", "directory"],
  opens: ["folder"],
  // Yore File Protocol — peer Neighbors shares (UI path stays /Neighbors/…);
  // `file:///Home/…` shows that file, selected, in its folder (a file dropped
  // on Page links to it); a link never runs what it names.
  // afp://<Mac>/<volume>/<path> — a classic Mac's file in Neighbors.
  // smb://<host>/<share>/<path> — a Windows/Samba share in Neighbors.
  schemes: ["yfp", "file", "afp", "smb"],
  creates: [
    {
      label: "Folder",
      type: "folder",
      defaultName: "New Folder",
      defaultRecord: { type: "folder" },
    },
  ],
  module: () => import("./index.ts"),

  // Guest 9P2000.L bridge for peer Neighbors shares on port 5640 (keeps
  // gateway-local VFS 9P on :564 untouched).
  proxy: {
    identity: "yore",
    listen: [{ port: 5640, protocol: "9p" }],
    dns: { zone: "files.internal" },
    module: () => import("../../sdk/system/neighbors/proxy.ts"),
  },

  // Scriptable surface — see docs/app-isolation.md §4.
  scriptClass: "Filer",
  scripting: () => import("./scripting.ts"),
  verbs: {
    showDesktop: {
      description: "Minimise every visible window so the desktop is uncovered.",
      args: {},
      // The dispatcher's raise-after-verb (issue #440) would restore a window
      // right after this verb minimized everything — opting out IS the verb.
      raises: false,
    },
    openFolder: {
      description: "Open a Filer window at the given VFS folder path.",
      args: { path: { type: "string" } },
    },
  },
};
