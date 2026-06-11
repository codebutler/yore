export const manifest = {
  label: "Stickies",
  kind: "app",
  category: "tool",
  icon: "px-sticker",
  description: "Sticky notes pinned to the desktop.",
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
};
