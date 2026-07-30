// Registry label + icon present as "Yore PC" (entry point to browse
// the whole VFS). The app itself is still Filer — each opened
// window labels its titlebar with the current folder name, not
// the registry label.
//
// category:'shell' keeps Yore PC out of every /Apps* and /System* mount
// (nothing lists `shell`). Launch surfaces are the desktop icon
// and the hard-coded Start menu entry — Yore PC is OS chrome, not
// user-installed software, so it shouldn't appear browsing files.
export const manifest = {
  label: "Yore PC",
  kind: "app",
  category: "shell",
  icon: "px-computer", // launcher glyph (Yore PC entry point)
  fileIcon: "px-folder", // folder-entry glyph
  description: "File browser for Yore.",
  keywords: ["files", "folders", "browser", "finder", "explorer", "pc", "filer", "directory"],
  opens: ["folder"],
  // Yore File Protocol — peer Network shares (UI path stays /Network/…).
  schemes: ["yfp"],
  creates: [
    {
      label: "Folder",
      type: "folder",
      defaultName: "New Folder",
      defaultRecord: { type: "folder" },
    },
  ],
  module: () => import("./index.ts"),

  // Scriptable surface — see docs/cross-app-scripting.md §7. Class name
  // is overridden to "Filer" (the registry label "Yore PC" would synthesize
  // a less obvious class; scripts read better as "Filer.showDesktop()").
  scriptClass: "Filer",
  verbs: {
    showDesktop: {
      description: "Minimise every visible window so the desktop is uncovered.",
      args: {},
      // The dispatcher's raise-after-verb (issue #440) would restore a window
      // right after this verb minimized everything — opting out IS the verb.
      raises: false,
    },
  },
};
