// Browser page address, navigation, and uncaught-error observation.
import { faultFromEvent, type PageHost } from "./lifecycle.ts";

/** An existing client can keep a dead fetch connection after the profile
 * owner's renderer exits. Check the fetch path before importing
 * the desktop. The worker answers this request without using the network. */
export async function checkProfileWorker() {
  const browser: Partial<Navigator> = navigator;
  const controller = browser.serviceWorker?.controller;
  const workerUrl = new URL("../../sw.js", import.meta.url);
  if (controller?.scriptURL !== workerUrl.href) return "ready";
  workerUrl.searchParams.set("profile-probe", "1");
  const signal = AbortSignal.timeout(5000);
  try {
    await fetch(workerUrl, { signal, cache: "no-store" });
    return "ready";
  } catch (error) {
    if (!signal.aborted) throw error;
  }

  const registration = await navigator.serviceWorker.getRegistration();
  // A plain reload still sends its navigation through the stalled worker.
  // Preserve a successor if the registration changed during the probe.
  if (registration?.installing || registration?.waiting) return "updating";
  console.warn("[profile] Service worker fetch timed out after profile takeover. Reloading.");
  if (registration?.active === controller) await registration.unregister();
  browserPageHost.reload();
  return "reloading";
}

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

/** Release profile ownership when Safari freezes a document into BFCache,
 * and reload if the browser later restores that document. */
export function onProfilePageCache(handlers: {
  onPersist: () => void;
  onRestore: () => void;
}): () => void {
  if (typeof window === "undefined") return () => {};
  const handlePageHide = (event: PageTransitionEvent) => {
    if (event.persisted) handlers.onPersist();
  };
  const handlePageShow = (event: PageTransitionEvent) => {
    if (event.persisted) handlers.onRestore();
  };
  window.addEventListener("pagehide", handlePageHide);
  window.addEventListener("pageshow", handlePageShow);
  return () => {
    window.removeEventListener("pagehide", handlePageHide);
    window.removeEventListener("pageshow", handlePageShow);
  };
}

export { showProfileNotice } from "./renderer/dom/profile-notice.ts";
