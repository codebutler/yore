// Browser lifecycle signals exposed as value-level capabilities.

export type Dispose = () => void;

/** Lifecycle state supplied by the host that owns the desktop window. */
export interface LifecycleHost {
  isPageHidden(): boolean;
  onPageHide(callback: () => void): Dispose;
  onVisibilityChange(callback: (hidden: boolean) => void): Dispose;
}
let lifecycleHost: LifecycleHost | null = null;
export function bindLifecycleHost(host: LifecycleHost): Dispose {
  if (lifecycleHost) throw new Error("Lifecycle host is already bound");
  lifecycleHost = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (lifecycleHost === host) lifecycleHost = null;
  };
}

export interface BrowserFault {
  readonly error: Error | null;
  readonly message: string;
  readonly filename: string;
  readonly line: number;
  readonly column: number;
  /** Where a worker fault was rethrown on this thread (`file:line:col`), else "". */
  readonly rethrownAt: string;
}

/** Whether the current browser page is hidden from the user. */
export function isPageHidden(): boolean {
  if (lifecycleHost) return lifecycleHost.isPageHidden();
  return typeof document !== "undefined" && document.hidden;
}

export function onPageHide(fn: () => void): Dispose {
  if (lifecycleHost) return lifecycleHost.onPageHide(fn);
  window.addEventListener("pagehide", fn);
  return () => window.removeEventListener("pagehide", fn);
}

export function onVisibilityChange(fn: (hidden: boolean) => void): Dispose {
  if (lifecycleHost) return lifecycleHost.onVisibilityChange(fn);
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

/** The fields of an uncaught-error event that a fault is built from. */
export interface FaultEventLike {
  readonly error?: unknown;
  readonly message: string;
  readonly filename: string;
  readonly lineno: number;
  readonly colno: number;
}

function isFaultEventLike(value: unknown): value is FaultEventLike {
  if (typeof value !== "object" || value === null || value instanceof Error) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.message === "string" &&
    typeof v.filename === "string" &&
    typeof v.lineno === "number" &&
    typeof v.colno === "number"
  );
}

/**
 * Normalize an uncaught-error event. A thrown value that is itself an error
 * event is unwrapped: emscripten's pthread glue rethrows a dead worker's
 * ErrorEvent (`worker.onerror = (e) => { throw e }`), which otherwise reports
 * as "Uncaught [object ErrorEvent]" at the rethrow site and hides the worker's
 * real message and location. The rethrow site is kept in `rethrownAt`.
 */
export function faultFromEvent(event: FaultEventLike): BrowserFault {
  let inner = event;
  for (let depth = 0; depth < 4 && isFaultEventLike(inner.error); depth++) inner = inner.error;
  if (inner === event) {
    return {
      error: event.error instanceof Error ? event.error : null,
      message: event.message,
      filename: event.filename,
      line: event.lineno,
      column: event.colno,
      rethrownAt: "",
    };
  }
  return {
    error: inner.error instanceof Error ? inner.error : null,
    message: inner.message || "Worker error",
    filename: inner.filename,
    line: inner.lineno,
    column: inner.colno,
    rethrownAt: event.filename ? `${event.filename}:${event.lineno}:${event.colno}` : "",
  };
}

/** A thrown value with no event around it (a process's uncaught exception). */
export function faultFromError(thrown: unknown): BrowserFault {
  const error = errorFromRejection(thrown);
  return { error, message: error.message, filename: "", line: 0, column: 0, rethrownAt: "" };
}

/** Observe uncaught browser faults as immutable language-level values. */
export function onBrowserFault(fn: (fault: BrowserFault) => void): Dispose {
  const handler = (event: ErrorEvent): void => fn(faultFromEvent(event));
  window.addEventListener("error", handler);
  return () => window.removeEventListener("error", handler);
}

/**
 * Normalize a rejection reason to an Error. A reason that is itself an error
 * event (a worker fault forwarded as a rejection) would otherwise stringify to
 * "[object ErrorEvent]"; report its message and location instead.
 */
export function errorFromRejection(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  if (isFaultEventLike(reason)) {
    const fault = faultFromEvent(reason);
    const where = fault.filename ? `${fault.filename}:${fault.line}:${fault.column}` : "";
    const via = fault.rethrownAt ? `rethrown at ${fault.rethrownAt}` : "";
    const detail = [where, via].filter(Boolean).join("; ");
    const at = detail ? ` (${detail})` : "";
    const error = new Error(`${fault.error?.message || fault.message}${at}`);
    error.name = fault.error?.name ?? error.name;
    error.stack = fault.error?.stack ?? "";
    return error;
  }
  return new Error(String(reason ?? "Unhandled rejection"));
}

/** Observe unhandled promise failures normalized to Error. */
export function onUnhandledError(fn: (error: Error) => void): Dispose {
  const handler = (event: PromiseRejectionEvent): void => {
    fn(errorFromRejection(event.reason));
  };
  window.addEventListener("unhandledrejection", handler);
  return () => window.removeEventListener("unhandledrejection", handler);
}

export function pageOrigin(): string {
  return typeof location === "undefined" ? "" : location.origin;
}

/** The page's full address, fragment included. */
export function pageHref(): string {
  return location.href;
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
