import type { LifecycleHost } from "./lifecycle.ts";
export const browserLifecycle: LifecycleHost = {
  isPageHidden: () => document.hidden,
  onPageHide(callback) {
    window.addEventListener("pagehide", callback);
    return () => {
      window.removeEventListener("pagehide", callback);
    };
  },
  onVisibilityChange(callback) {
    const listener = () => {
      callback(document.hidden);
    };
    document.addEventListener("visibilitychange", listener);
    return () => {
      document.removeEventListener("visibilitychange", listener);
    };
  },
  onUnhandledRejection(callback) {
    const listener = (event: PromiseRejectionEvent) => {
      callback(event.reason);
    };
    window.addEventListener("unhandledrejection", listener);
    return () => {
      window.removeEventListener("unhandledrejection", listener);
    };
  },
};
export async function browserFontsReady(): Promise<void> {
  await document.fonts.ready;
}
