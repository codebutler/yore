// Character Map–style browser for every icon in img/icons/ (all
// four vendored sets + pc/ + dotto). Click a tile to copy the
// identifier (emoji char for dotto, filename for others).
export const manifest = {
  label: "Glyphs",
  kind: "app",
  category: "accessories",
  icon: "px-icons",
  description: "Browse and copy icon glyphs and emoji.",
  keywords: ["icons", "glyphs", "character map", "symbols", "emoji", "pictograms"],
  help: "js/apps/glyphs/help.md",
  module: () => import("./index.ts"),
};
