// Temporary same-page main-thread control for the #2013 Tips latency probe.
import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { quitApp } from "../../sdk/system/apps.ts";
import { buildTipsView, type TipsView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<TipsView>(
    context,
    {
      app: "tips-main-control",
      title: "Tip of the Day",
      singleton: true,
      minimized: true,
      noMaximize: true,
      noResize: true,
      utility: true,
      width: 460,
      height: 250,
    },
    (window) => buildTipsView(window, { requestClose: () => quitApp("tips-main-control") }),
    {
      onShow: (view) => view.refresh(),
      onQuit: (view) => view.dispose(),
    },
  );
  return { ...app, openUrl: () => app.show() };
}
