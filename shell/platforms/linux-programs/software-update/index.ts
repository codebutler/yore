// Software Update: a window over the update service (sdk/platform/
// system-updates.ts). It does none of the work, and may be closed while an
// update goes on.
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { toolkitApp } from "../../../../sdk/system/windows/toolkit-app.ts";
import { buildUpdateView, type UpdateView } from "./view.ts";

export function create(context: AppFactoryContext) {
  return toolkitApp<UpdateView>(
    context,
    {
      app: "software-update",
      title: "Software Update",
      label: "Software Update",
      singleton: true,
      minimized: true,
      width: 600,
      height: 520,
      minWidth: 440,
      minHeight: 380,
    },
    buildUpdateView,
    {
      onShow: (view) => {
        view.shown();
      },
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
}
