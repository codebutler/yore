import { networkHost } from "./network-host.ts";
// Browser lifecycle signals exposed as value-level capabilities.

export type Dispose = () => void;

/** Lifecycle state supplied by the host that owns the desktop window. */
export interface LifecycleHost {
  onUnhandledRejection(callback: (reason: unknown) => void): Dispose;
  isPageHidden(): boolean;
  onPageHide(callback: () => void): Dispose;
  onVisibilityChange(callback: (hidden: boolean) => void): Dispose;
  /** Whether what is drawn now is on a screen that is on, where the host knows:
   *  not while the screens are off, nor before the first picture after that. */
  isOnScreen?(): boolean;
  onScreenChange?(callback: () => void): Dispose;
}

/** The page address and browser fault stream, when the selected host has one. */
export interface PageHost {
  origin(): string;
  href(): string;
  search(): string;
  isAutomated(): boolean;
  reload(): void;
  replaceUrl(url: string): void;
  onFault(callback: (fault: BrowserFault) => void): Dispose;
}

let pageHost: PageHost | null = null;
export function bindPageHost(host: PageHost): Dispose {
  if (pageHost) throw new Error("Page host is already bound");
  pageHost = host;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    if (pageHost === host) pageHost = null;
  };
}

function requirePageHost(): PageHost {
  if (!pageHost) throw new Error("Page host is not bound");
  return pageHost;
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

function host(): LifecycleHost {
  if (!lifecycleHost) throw new Error("Lifecycle host is not bound");
  return lifecycleHost;
}
export function isPageHidden(): boolean {
  return host().isPageHidden();
}
export function onPageHide(fn: () => void): Dispose {
  return host().onPageHide(fn);
}
export function onVisibilityChange(fn: (hidden: boolean) => void): Dispose {
  return host().onVisibilityChange(fn);
}
/** Whether the user could see what is drawn now; true where the host cannot tell. */
export function isOnScreen(): boolean {
  return host().isOnScreen?.() ?? true;
}
export function onScreenChange(fn: () => void): Dispose {
  return host().onScreenChange?.(fn) ?? (() => {});
}
export function onBrowserOffline(fn: () => void): Dispose {
  const network = networkHost();
  let online = network.read().online;
  return network.subscribe(() => {
    const next = network.read().online;
    if (online && !next) fn();
    online = next;
  });
}
export function onUnhandledRejection(fn: (reason: unknown) => void): Dispose {
  return host().onUnhandledRejection(fn);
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
    rethrownAt: event.filename
      ? `${event.filename}:${String(event.lineno)}:${String(event.colno)}`
      : "",
  };
}

/** A thrown value with no event around it (a process's uncaught exception). */
export function faultFromError(thrown: unknown): BrowserFault {
  const error = errorFromRejection(thrown);
  return { error, message: error.message, filename: "", line: 0, column: 0, rethrownAt: "" };
}

/** Observe uncaught browser faults as immutable language-level values. */
export function onBrowserFault(fn: (fault: BrowserFault) => void): Dispose {
  return requirePageHost().onFault(fn);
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
    const where = fault.filename
      ? `${fault.filename}:${String(fault.line)}:${String(fault.column)}`
      : "";
    const via = fault.rethrownAt ? `rethrown at ${fault.rethrownAt}` : "";
    const detail = [where, via].filter(Boolean).join("; ");
    const at = detail ? ` (${detail})` : "";
    const error = new Error(`${fault.error?.message || fault.message}${at}`);
    error.name = fault.error?.name ?? error.name;
    error.stack = fault.error?.stack ?? "";
    return error;
  }
  // Rejection diagnostics intentionally retain String formatting for arbitrary thrown values.
  // oxlint-disable-next-line typescript/no-base-to-string
  return new Error(String(reason ?? "Unhandled rejection"));
}

/** Observe unhandled promise failures normalized to Error. */
export function onUnhandledError(fn: (error: Error) => void): Dispose {
  return onUnhandledRejection((reason) => {
    fn(errorFromRejection(reason));
  });
}

export function pageOrigin(): string {
  return pageHost?.origin() ?? "";
}

/** The page's full address, fragment included. */
export function pageHref(): string {
  return requirePageHost().href();
}

export function pageSearch(): string {
  return pageHost?.search() ?? "";
}

export function isAutomatedBrowser(): boolean {
  return pageHost?.isAutomated() ?? false;
}

export function reloadPage(): void {
  requirePageHost().reload();
}

/** Replace the visible page URL without navigating or exposing History. */
export function replacePageUrl(url: string): void {
  requirePageHost().replaceUrl(url);
}
