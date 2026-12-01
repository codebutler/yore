// Browser page address, navigation, and uncaught-error observation.
import { faultFromEvent, type PageHost } from "./lifecycle.ts";

export const browserPageHost: PageHost = {
  origin: () => location.origin,
  href: () => location.href,
  search: () => location.search,
  isAutomated: () => {
    const browser: Partial<Navigator> = navigator;
    return browser.webdriver === true;
  },
  reload: () => {
    location.reload();
  },
  replaceUrl: (url) => {
    history.replaceState(null, "", url);
  },
  onFault(callback) {
    const handler = (event: ErrorEvent) => {
      callback(faultFromEvent(event));
    };
    window.addEventListener("error", handler);
    return () => {
      window.removeEventListener("error", handler);
    };
  },
};

export { showProfileNotice } from "./renderer/dom/profile-notice.ts";
