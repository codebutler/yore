// Registry label + icon present as "Yore Computer" (entry point to browse
// the whole VFS). The app itself is still Filer — each opened
// window labels its titlebar with the current folder name, not
// the registry label.
//
// category:'shell' keeps Yore Computer out of every /Apps* and /System* mount
// (nothing lists `shell`). Launch surfaces are the desktop icon
// and the hard-coded Start menu entry — Yore Computer is OS chrome, not
// user-installed software, so it shouldn't appear browsing files.
export const manifest = {
  label: "Yore Computer",
  kind: "app",
  category: "shell",
  icon: "px-computer", // launcher glyph (Yore Computer entry point)
  fileIcon: "px-folder", // folder-entry glyph
  description: "File browser for Yore.",
  keywords: ["files", "folders", "browser", "finder", "explorer", "pc", "filer", "directory"],
  opens: ["folder"],
  // Yore File Protocol — peer Neighbors shares (UI path stays /Neighbors/…).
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
  // is overridden to "Filer" (the registry label "Yore Computer" would synthesize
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
