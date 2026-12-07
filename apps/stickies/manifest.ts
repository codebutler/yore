export const manifest = {
  label: "Stickies",
  kind: "app",
  category: "personal",
  icon: "px-sticker",
  description: "Sticky notes pinned to the desktop.",
  help: "apps/stickies/help.md",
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
      create: async (parentPath: string, extras: Record<string, unknown>) => {
        const mod = await import("./index.ts");
        return mod.createSticky(parentPath, extras);
      },
    },
  ],
  module: () => import("./index.ts"),

  // Scriptable surface — see docs/app-isolation.md §4.
  scripting: () => import("./scripting.ts"),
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
      raises: false, // read-only query — don't raise the window (issue #440)
    },
    notes: {
      description: "Return every sticky as a record: {path, name, text, color, pinned}.",
      args: {},
      returns: { type: "list", of: "record" },
      raises: false, // read-only query — don't raise the window (issue #440)
    },
  },
};
