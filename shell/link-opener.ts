// The desktop's default for a clicked link in styled text (sdk/gui
// styled-text.ts `run(...).link(href)`): an internal scheme goes to the app
// that claims it through the URL registry; a web address opens in Surf.
// A widget with its own `onLink` handler never reaches this.

import { setLinkOpener } from "../sdk/platform/link-opener.ts";
import { dispatchUrl } from "../sdk/system/urls.ts";
import { loadAppModule } from "../sdk/system/apps.ts";

export function installLinkOpener(): () => void {
  setLinkOpener((href) => {
    if (/^https?:\/\//i.test(href)) {
      void loadAppModule("surf").then((surf) => surf?.openUrl?.(href) ?? surf?.show?.());
      return;
    }
    dispatchUrl(href).catch((error: unknown) => console.warn("[links] dispatch failed:", error));
  });
  return () => setLinkOpener(null);
}
