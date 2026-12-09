// A todo list written in React (JSX over the toolkit's own widgets): the
// proof of concept for sdk/gui/react.ts.
import { CREDITS } from "../../sdk/system/apps/credits.ts";

export const manifest = {
  label: "React Todo",
  kind: "app",
  category: "accessories",
  // A proof of concept, not an app the Start menu offers: launch it with Run
  // (F2 → "React Todo"), the `react-todo:` URL, or /Apps/Accessories.
  startMenu: false,
  icon: "px-checkbox-on",
  description: "A todo list written in React, drawn with the desktop's own widgets.",
  credits: [CREDITS.react],
  keywords: ["todo", "to do", "tasks", "react", "jsx", "list", "checklist"],
  help: "apps/react-todo/help.md",
  module: () => import("./index.ts"),
};
