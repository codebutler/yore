// Surf — browser for the in-world web (sdk/gui toolkit). Lifecycle-only:
// the UI lives in view.ts. Multi-instance: every Start-menu launch /
// openFile / surf: link opens a fresh window with its own history + sidebar
// (toolkitApp without `singleton` mounts a new yore-window per show()).
// Scripting verbs act on the frontmost window via `active()`.

import type { AppFactoryContext } from "../../sdk/system/apps/internal/app-registry-types.ts";
import { toolkitApp } from "../../sdk/system/windows/internal/toolkit-app.ts";
import { YoreError } from "../../sdk/std/errors.ts";
import { ensureNetworkForBrowse } from "../../sdk/system/web.ts";
import { buildSurfView, type SurfView } from "./view.ts";

export function create(context: AppFactoryContext) {
  let openWindowImpl: (url?: string | null) => Promise<void> = async () => {};
  const app = toolkitApp<SurfView>(
    context,
    { app: "surf", title: "Surf", width: 760, height: 520 },
    (window) =>
      buildSurfView(window, {
        openWindow: (url) => {
          void openWindowImpl(url);
        },
      }),
    // onClose: per-window teardown (engine + server-list subs). onQuit alone
    // misses windows already closed in a multi-instance app (#875 / #860).
    { onClose: (view) => view.dispose(), onQuit: (view) => view.dispose() },
  );

  // Open a fresh window (toolkitApp show() mounts a new one) and optionally
  // point it at a URL. show() activates the new window, so active() is it.
  async function openWindow(url?: string | null): Promise<void> {
    await app.show();
    if (url) await app.active()?.navigate(url);
  }
  openWindowImpl = openWindow;

  async function show(opts?: { url?: string }): Promise<void> {
    ensureNetworkForBrowse();
    await openWindow(opts?.url);
  }

  async function openFile(entry?: { path?: string; file?: string }): Promise<void> {
    const url = entry?.path ? "file://" + entry.path : entry?.file;
    if (!url) return;
    await openWindow(url);
  }

  // yore:// scheme entry point (sdk/system/urls.js). Opens a fresh window
  // pointed at the link's target.
  async function openUrl(url: unknown): Promise<void> {
    const raw = typeof url === "string" ? url : (url as { href?: string } | null)?.href || "";
    ensureNetworkForBrowse();
    await openWindow(raw);
  }

  // ── Scripting verbs (manifest `verbs:` — docs/cross-app-scripting.md) ──
  // Surf is multi-instance; verbs act on the frontmost window.
  function front(): SurfView {
    const inst = app.active();
    if (!inst) {
      throw new YoreError("No Surf window is open", "APP_NOT_RUNNING");
    }
    return inst;
  }

  async function open({ url }: { url: string }): Promise<void> {
    ensureNetworkForBrowse();
    let inst = app.active();
    if (!inst) {
      await app.show();
      inst = app.active();
    }
    inst?.raise();
    await inst?.navigate(url);
  }

  function currentUrl(): string | null {
    return front().currentUrl();
  }

  async function back(): Promise<void> {
    await front().goBack();
  }

  async function forward(): Promise<void> {
    await front().goForward();
  }

  async function reload(): Promise<void> {
    await front().reload();
  }

  return { ...app, show, openFile, openUrl, open, currentUrl, back, forward, reload };
}
