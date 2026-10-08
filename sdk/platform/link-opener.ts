// Where a clicked link in styled text goes by default. The desktop session
// installs the system URL handler at boot (`shell/link-opener.ts` → `dispatchUrl`);
// the platform never imports upward to reach it. A widget with its own
// `onLink` handler never gets here.

let opener: ((href: string) => void) | null = null;

/** Install the desktop's URL handler. */
export function setLinkOpener(open: ((href: string) => void) | null): void {
  opener = open;
}

/** Open href through the installed handler. */
export function openLink(href: string): void {
  if (opener) opener(href);
  else console.warn(`[links] no URL handler installed; dropped ${href}`);
}
