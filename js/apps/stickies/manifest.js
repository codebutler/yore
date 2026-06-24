export const manifest = {
  label: "Stickies",
  kind: "app",
  category: "tool",
  icon: "px-sticker",
  description: "Sticky notes pinned to the desktop.",
  help: "js/apps/stickies/help.md",
  keywords: ["notes", "sticky", "post-it", "reminder", "memo", "todo"],
  opens: ["note"],
  creates: [
    {
      label: "Sticky",
      type: "note",
      defaultName: "Sticky 1",
      // Custom create() handler — lands the sticky in
      // /Home/Documents/Stickies/ no matter where the menu fired,
      // and opens it immediately on the desktop layer.
      create: async (parentPath, extras) => {
        const mod = await import("./index.js");
        return mod.createSticky(parentPath, extras);
      },
    },
  ],
  module: () => import("./index.js"),

  // Scriptable surface — see docs/cross-app-scripting.md §7.
  verbs: {
    newNote: {
      description: "Create a new sticky on the desktop, optionally pre-filled with text.",
      args: { text: { type: "string", optional: true } },
      returns: { type: "string", description: "VFS path of the new sticky" },
    },
    count: {
      description: "Return the number of stickies.",
      args: {},
      returns: { type: "int" },
    },
    notes: {
      description: "Return every sticky as a record: {path, name, text, color, pinned}.",
      args: {},
      returns: { type: "list", of: "record" },
    },
  },
};
