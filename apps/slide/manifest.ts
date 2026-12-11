import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "Slide",
  kind: "app",
  category: "desk",
  icon: "px-presentation",
  fileIcon: "px-card",
  description: "HyperCard-style stack of cards.",
  credits: [CREDITS.wren, CREDITS.yjs],
  help: "apps/slide/help.md",
  keywords: [
    "slide",
    "slides",
    "stack",
    "hypercard",
    "presentation",
    "deck",
    "cards",
    "powerpoint",
    "keynote",
  ],
  opens: ["slide"],
  creates: [
    {
      label: "Stack",
      type: "slide",
      defaultName: "New Stack",
      defaultRecord: {
        type: "slide",
        creator: "slide",
        body: '{"version":1,"width":640,"height":400,"current":0,"cards":[{"id":"card-init0001","paint":"","objects":[]}]}',
      },
    },
  ],
  module: () => import("./index.ts"),
  worker: new URL("./index.ts", import.meta.url).href,
  workerWren: true,

  // Scriptable surface — see docs/app-isolation.md §4. Verbs act on
  // the frontmost open stack window. Names mirror the in-stack button-script
  // API (apps/slide/script.js) so authors learn one vocabulary; the two
  // run in separate VMs (button scripts in the stack's own VM, these in
  // Scribe's), so the identical class name doesn't collide.
  scripting: () => import("./scripting.ts"),
  verbs: {
    next: {
      description: "Go to the next card in the frontmost stack.",
      args: {},
    },
    previous: {
      description: "Go to the previous card in the frontmost stack.",
      args: {},
    },
    first: {
      description: "Go to the first card in the frontmost stack.",
      args: {},
    },
    last: {
      description: "Go to the last card in the frontmost stack.",
      args: {},
    },
    goTo: {
      description: "Jump to a card by 1-based number in the frontmost stack.",
      args: { card: { type: "int" } },
    },
    count: {
      description: "Return the number of cards in the frontmost stack.",
      args: {},
      returns: { type: "int" },
      raises: false, // read-only query — don't raise the window (issue #440)
    },
    current: {
      description: "Return the 1-based number of the card currently shown.",
      args: {},
      returns: { type: "int" },
      raises: false, // read-only query — don't raise the window (issue #440)
    },
  },
};
