import { bindLifecycleHost } from "../sdk/platform/lifecycle.ts";
import { browserLifecycle, browserFontsReady } from "../sdk/platform/browser-lifecycle.ts";
import { bindFontsReady } from "../sdk/platform/fonts.ts";
import { bindNetworkHost } from "../sdk/platform/network-host.ts";
import { browserNetwork } from "../sdk/platform/browser-network.ts";
import { bindClipboardHost } from "../sdk/platform/clipboard.ts";
import { browserClipboard, observeBrowserClipboard } from "../sdk/platform/browser-clipboard.ts";

const unbindLifecycle = bindLifecycleHost(browserLifecycle);
const unbindFonts = bindFontsReady(browserFontsReady);
const unbindNetwork = bindNetworkHost(browserNetwork);
const unbindClipboard = bindClipboardHost(browserClipboard);
const stopClipboard = observeBrowserClipboard();
export function releaseBrowserHost(): void {
  unbindLifecycle();
  unbindFonts();
  unbindNetwork();
  stopClipboard();
  unbindClipboard();
}
