// The desktop's default for a clicked link in styled text (sdk/gui
// styled-text.ts `run(...).link(href)`): an internal scheme goes to the app
// that claims it through the URL registry; a web address opens in Surf.
// A widget with its own `onLink` handler never reaches this.

import { setLinkOpener } from "../sdk/platform/link-opener.ts";
import { dispatchUrl } from "../sdk/system/urls.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "warn"> & {
  warn(...args: unknown[]): unknown;
};

export function installLinkOpener(): () => void {
  setLinkOpener((href) => {
    dispatchUrl(href).catch((error: unknown) => console.warn("[links] dispatch failed:", error));
  });
  return () => {
    setLinkOpener(null);
  };
}
