// The print queue: lifecycle only; the window is view.ts.
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { toolkitApp } from "../../../../sdk/system/windows/toolkit-app.ts";
import { buildQueueView } from "./view.ts";

export const create = (context: AppFactoryContext) =>
  toolkitApp(
    context,
    {
      app: "printing",
      title: "Print Queue",
      label: "Print Queue",
      singleton: true,
      contentWidth: 480,
      contentHeight: 280,
      minWidth: 340,
      minHeight: 220,
      noMaximize: true,
    },
    buildQueueView,
    {
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
