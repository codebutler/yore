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
import { isStandaloneBrowserDisplay } from "../sdk/platform/browser-system-info.ts";
import { fromExternalLink } from "../sdk/system/urls.ts";
import type { DesktopHostPlatform } from "./desktop-runtime.ts";

export const browserHostPlatform: Omit<DesktopHostPlatform, "desktop"> = {
  isApple: isApplePlatform(),
  browserTab: !isStandaloneBrowserDisplay(),
  portableLinkBase: pageHref(),
  faults: { onFault: onBrowserFault, onUnhandled: onUnhandledError, restart: reloadPage },
  // A page opened from an invite web link (…#link=<internal URL>) routes the
  // inner URL; the fragment is stripped so the secret neither lingers in the
  // address bar nor survives a reload.
  launchLink() {
    const href = pageHref();
    const inner = fromExternalLink(href);
    if (inner) {
      try {
        replacePageUrl(href.split("#")[0]);
      } catch {}
    }
    return inner;
  },
};
