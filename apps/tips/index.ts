// Tips — the classic "Tip of the Day" welcome dialog. Lifecycle-only; the UI
// (and the Startup-folder-backed checkbox) lives in ./view.ts (DOM-free,
// gate-checked). Singleton utility window.
//
// openUrl is the boot-time entry: the Startup alias targets `tips:startup`
// (sdk/system/urls.js), so a login launch lands here — same as Stickies. Both
// paths just open the tip window; onShow re-syncs the checkbox with the
// filesystem (the user may have deleted the alias in Filer in the meantime).

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { APPS, quitApp } from "../../sdk/system/apps.ts";
import { appDataFolder, folder } from "../../sdk/system/files.ts";
import { propertyAt } from "../../sdk/std/record.ts";
import { tipsHere } from "./tips.ts";
import { buildTipsView, type TipsView } from "./view.ts";

export function create(context: AppFactoryContext) {
  const app = toolkitApp<TipsView>(
    context,
    {
      app: "tips",
      title: "Tip of the Day",
      singleton: true,
      minimized: true,
      noMaximize: true,
      noResize: true,
      utility: true,
      width: 460,
      height: 250,
    },
    (window) =>
      buildTipsView(window, {
        requestClose: () => quitApp("tips"),
        tips: tipsHere({
          hasApp: (id) => propertyAt(APPS, id) !== undefined,
          yoreHome: appDataFolder("startup") === `${folder("home")}/Library/startup`,
        }),
      }),
    {
      onShow: (view) => view.refresh(),
      onQuit: (view) => {
        view.dispose();
      },
    },
  );
  return { ...app, openUrl: () => app.show() };
}
