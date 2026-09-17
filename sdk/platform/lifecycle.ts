// Browser lifecycle signals exposed as value-level capabilities.

export type Dispose = () => void;

export interface BrowserFault {
  readonly error: Error | null;
  readonly message: string;
  readonly filename: string;
  readonly line: number;
  readonly column: number;
}

/** Whether the current browser page is hidden from the user. */
export function isPageHidden(): boolean {
  return typeof document !== "undefined" && document.hidden;
}

/** Whether this host is a browser main thread capable of spawning workers. */
export function canUseBackgroundWorker(): boolean {
  return typeof document !== "undefined" && typeof Worker !== "undefined";
}

export function onPageHide(fn: () => void): Dispose {
  window.addEventListener("pagehide", fn);
  return () => window.removeEventListener("pagehide", fn);
}

export function onVisibilityChange(fn: (hidden: boolean) => void): Dispose {
  const handler = () => fn(document.hidden);
  document.addEventListener("visibilitychange", handler);
  return () => document.removeEventListener("visibilitychange", handler);
}

export function onBrowserOffline(fn: () => void): Dispose {
  window.addEventListener("offline", fn);
  return () => window.removeEventListener("offline", fn);
}

/** Observe unhandled promise failures without exposing the browser event. */
export function onUnhandledRejection(fn: (reason: unknown) => void): Dispose {
  const handler = (event: PromiseRejectionEvent) => fn(event.reason);
  window.addEventListener("unhandledrejection", handler);
  return () => window.removeEventListener("unhandledrejection", handler);
}

/** Observe uncaught browser faults as immutable language-level values. */
export function onBrowserFault(fn: (fault: BrowserFault) => void): Dispose {
  if (typeof window === "undefined") return () => {};
  const handler = (event: ErrorEvent): void => {
    fn({
      error: event.error instanceof Error ? event.error : null,
      message: event.message,
      filename: event.filename,
      line: event.lineno,
      column: event.colno,
    });
  };
  window.addEventListener("error", handler);
  return () => window.removeEventListener("error", handler);
}

/** Observe unhandled promise failures normalized to Error. */
export function onUnhandledError(fn: (error: Error) => void): Dispose {
  if (typeof window === "undefined") return () => {};
  const handler = (event: PromiseRejectionEvent): void => {
    const error =
      event.reason instanceof Error
        ? event.reason
        : new Error(String(event.reason ?? "Unhandled rejection"));
    fn(error);
  };
  window.addEventListener("unhandledrejection", handler);
  return () => window.removeEventListener("unhandledrejection", handler);
}

export function pageOrigin(): string {
  return typeof location === "undefined" ? "" : location.origin;
}

export function pageSearch(): string {
  return typeof location === "undefined" ? "" : location.search;
}

export function isAutomatedBrowser(): boolean {
  return typeof navigator !== "undefined" && navigator.webdriver === true;
}

export function reloadPage(): void {
  location.reload();
}

/** Replace the visible page URL without navigating or exposing History. */
export function replacePageUrl(url: string): void {
  history.replaceState(null, "", url);
}
