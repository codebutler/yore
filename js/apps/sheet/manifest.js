export const manifest = {
  label: "Sheet",
  kind: "app",
  category: "desk",
  icon: "px-grid-2x2",
  fileIcon: "px-grid-2x2",
  description: "Spreadsheet with cells and formulas.",
  help: "js/apps/sheet/help.md",
  keywords: ["spreadsheet", "cells", "excel", "table", "numbers", "formulas", "rows", "columns"],
  opens: ["sheet"],
  creates: [
    {
      label: "Sheet",
      type: "sheet",
      defaultName: "New Sheet",
      defaultRecord: {
        type: "sheet",
        creator: "sheet",
        body: '{"version":1,"cells":{},"cols":{},"rows":{},"images":[]}',
      },
    },
  ],
  module: () => import("./index.ts"),
};
