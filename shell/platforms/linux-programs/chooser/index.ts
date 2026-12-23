// The Chooser: lifecycle only; the window is view.ts.
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { toolkitApp } from "../../../../sdk/system/windows/toolkit-app.ts";
import { buildChooserView, type ChooserView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<ChooserView>(
    context,
    {
      app: "chooser",
      title: "Chooser",
      label: "Chooser",
      singleton: true,
      contentWidth: 740,
      contentHeight: 494,
      minWidth: 560,
      minHeight: 420,
      noMaximize: true,
    },
    buildChooserView,
    {
      onShow: (view) => {
        view.focus();
      },
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
  return {
    ...app,
    /** `chooser:wifi`, `chooser:sound`, `chooser:input`, `chooser:printer`,
     *  `chooser:computer`. */
    async openUrl(url: string | URL) {
      await app.show();
      app.active()?.choose(String(url).replace(/^chooser:\/*/i, ""));
    },
  };
}
