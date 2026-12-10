// React Todo — lifecycle only. The UI is React components in ./view.tsx,
// rendered into the window by the toolkit's React bindings.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { buildTodoView, type TodoView } from "./view.tsx";

export function create(context: AppFactoryContext) {
  return toolkitApp<TodoView>(
    context,
    {
      app: "react-todo",
      title: "React Todo",
      singleton: true,
      minimized: true,
      width: 380,
      height: 440,
      minWidth: 300,
      minHeight: 260,
    },
    (window) => buildTodoView(window),
    {
      onShow: (view) => {
        view.focus();
      },
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
}
