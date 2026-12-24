import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Wrench",
  kind: "app",
  category: "studio",
  icon: "px-wrench",
  description: "Visual Basic–style form designer.",
  credits: [CREDITS.wren, CREDITS.codemirror, CREDITS.yjs, CREDITS.yCodemirror, CREDITS.yaml],
  help: "apps/wrench/help.md",
  keywords: ["wrench", "visual basic", "vb", "form", "designer", "rad", "gui builder", "ide"],
  opens: ["wrench"],
  secondaryOpens: ["wap"],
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
  worker: new URL("./index.ts", import.meta.url).href,
  workerWren: true,

  scripting: () => import("./scripting.ts"),
  verbs: {
    new: {
      description: "Open a fresh Wrench project (a blank Window1) in a new window.",
      args: {},
      returns: { type: "string", description: "VFS path of the new draft" },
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
    // The IDE's add-in surface (F12.3): an add-in is any script that calls
    // these. Each acts on the frontmost project, as one named undo step.
    open: {
      description: "Open the Wrench project at a path in its own window.",
      args: { path: { type: "string" } },
      returns: { type: "string", description: "The project's path" },
    },
    addControl: {
      description:
        "Add a control of a Toolbox type (Button, Label, ListBox…) below the form's others; returns its name.",
      args: {
        type: { type: "string" },
        name: { type: "string", optional: true },
        form: { type: "string", optional: true },
      },
      returns: { type: "string" },
    },
    setProperty: {
      description:
        "Set a property of a control (by name), or of the form when no object is given, as the Properties window would.",
      args: {
        object: { type: "string", optional: true },
        property: { type: "string" },
        value: { type: "any" },
        form: { type: "string", optional: true },
      },
    },
    insertCode: {
      description:
        "Put lines of code into a form's or module's code (into: its name), before a 1-based line or at the end; returns the line it starts at.",
      args: {
        code: { type: "string" },
        into: { type: "string", optional: true },
        line: { type: "int", optional: true },
      },
      returns: { type: "int" },
    },
    run: {
      description:
        "Start the frontmost project (as F5 does). One the user did not write or save themselves is asked about first.",
      args: {},
    },
    end: {
      description: "End the frontmost project's run.",
      args: {},
    },
  },
};
