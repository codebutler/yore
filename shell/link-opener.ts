// The desktop's default for a clicked link in styled text (sdk/gui
// styled-text.ts `run(...).link(href)`): an internal scheme goes to the app
// that claims it through the URL registry, as does the one inside a link Yore
// made; any other web address opens in Surf as the page it is, for the text
// may be a stranger's. A widget with its own `onLink` handler never reaches this.

import { setLinkOpener } from "../sdk/platform/link-opener.ts";
import { dispatchUrl, openWebUrl } from "../sdk/system/urls.ts";
import { isOwnLink } from "../sdk/system/urls/internal/own-link.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "warn"> & {
  warn(...args: unknown[]): unknown;
};

function open(href: string): Promise<boolean> {
  const url = URL.canParse(href) ? new URL(href) : null;
  const web = url?.protocol === "https:" || url?.protocol === "http:";
  return url && web && !isOwnLink(url) ? openWebUrl(url.href) : dispatchUrl(href);
}

export function installLinkOpener(): () => void {
  setLinkOpener((href) => {
    open(href).catch((error: unknown) => console.warn("[links] dispatch failed:", error));
  });
  return () => {
    setLinkOpener(null);
  };
}
