export const manifest = {
  label: "Wrench",
  kind: "app",
  category: "studio",
  icon: "px-wrench",
  description: "Visual Basic–style form designer.",
  help: "js/apps/wrench/help.md",
  keywords: ["wrench", "visual basic", "vb", "form", "designer", "rad", "gui builder", "ide"],
  opens: ["wrench"],
  openExts: ["wrench"],
  creates: [
    {
      label: "Wrench Project",
      type: "wrench",
      defaultName: "Untitled.wrench",
      // An empty body is a new project (project-model's parseProject) — keeps this
      // registry-loaded literal import-light.
      defaultRecord: { type: "wrench", creator: "wrench", body: "" },
    },
  ],
  module: () => import("./index.ts"),
  // The run-time object model as data, for Help's Wren ▸ Wrench Object Model
  // pages — the same description the prelude, completion and the Object
  // Browser read.
  objectModel: () =>
    import("../../../sdk/wren/runtime/object-model.ts").then((m) => m.wrenchClasses()),

  verbs: {
    new: {
      description: "Open a fresh Wrench project (a blank Form1) in a new window.",
      args: {},
      returns: { type: "string", description: "VFS path of the new draft" },
      jsMethod: "newProject",
    },
    content: {
      description: "Return the frontmost project's document as JSON text.",
      args: {},
      returns: { type: "string" },
      raises: false,
    },
    save: {
      description: "Flush the frontmost project's pending edits to disk.",
      args: {},
    },
  },
};
