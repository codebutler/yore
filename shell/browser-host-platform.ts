// The browser's answers to what the shared boot asks of a host
// (DesktopHostPlatform): its keyboard, its fault events, and the invite link
// in the page's address. Both browser renderers (DOM and `?renderer=skia`)
// boot with this one value.

import {
  onBrowserFault,
  onUnhandledError,
  pageHref,
  reloadPage,
  replacePageUrl,
} from "../sdk/platform/lifecycle.ts";
import { isApplePlatform } from "../sdk/platform/system-info.ts";
import { isBrowserTabDisplay } from "../sdk/platform/browser-system-info.ts";
import { fromExternalLink } from "../sdk/system/urls.ts";
import { yoreFilePanelHost } from "../sdk/system/dialog/internal/file-picker.ts";
import type { DesktopHostPlatform } from "./desktop-runtime.ts";

export const browserHostPlatform: Omit<DesktopHostPlatform, "desktop"> = {
  isApple: isApplePlatform(),
  browserTab: isBrowserTabDisplay(),
  portableLinkBase: pageHref(),
  filePanels: yoreFilePanelHost,
  faults: { onFault: onBrowserFault, onUnhandled: onUnhandledError, restart: reloadPage },
  // A page opened from an invite web link (…#link=<internal URL>) routes the
  // inner URL; the fragment is stripped so the secret neither lingers in the
  // address bar nor survives a reload.
  launchLink() {
    const href = pageHref();
    const inner = fromExternalLink(href);
    if (inner) {
      try {
        replacePageUrl(href.split("#")[0] ?? href);
      } catch {}
    }
    return inner;
  },
};
