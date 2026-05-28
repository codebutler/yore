export const manifest = {
  label: "Slide",
  kind: "app",
  category: "work",
  icon: "px-presentation",
  fileIcon: "px-card",
  description: "HyperCard-style stack of cards.",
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
  module: () => import("./index.js"),
};
