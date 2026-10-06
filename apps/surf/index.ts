// Surf — browser for the in-world web (sdk/gui toolkit). Lifecycle-only:
// the UI lives in view.ts (a window) and tab-view.ts (a page). Multi-window:
// a Start-menu launch opens a fresh window with one tab; a link, a file or a
// yore:// URL opens a TAB in the frontmost window (a new window when none).
// Tabs move between Surf windows by dragging, and a tab dragged onto the
// desktop opens a new Surf window. Scripting verbs act on the frontmost
// window's focused tab via `active()`.

import type { AppFactoryContext } from "../../sdk/system/apps.ts";
import { toolkitApp } from "../../sdk/system/windows/toolkit-app.ts";
import { closeWindow } from "../../sdk/system/windows.ts";
import type { DocumentWindowHost, Window } from "../../sdk/gui/toolkit.ts";
import { YoreError } from "../../sdk/std/errors.ts";
import { ensureNetworkForBrowse } from "../../sdk/system/web.ts";
import { buildSurfView, type SurfView } from "./view.ts";

export function create(context: AppFactoryContext) {
  // Every open window's view, to find the one a dragged tab is leaving.
  const views = new Map<SurfView, Window>();
  let tabSeq = 0;
  // A torn-off tab's window takes its frame in `build`, before it shows.
  let nextRect: { x: number; y: number; width: number; height: number } | null = null;
  let lastBuilt: SurfView | null = null;

  // A tab dropped in `dest` from another Surf window: lift its record out of
  // the window that holds it and land it here, in one turn, so the layout
  // hands the live page across. Emptying the source closes it.
  function adoptTab(dest: SurfView, id: string): void {
    if (dest.hasTab(id)) return;
    const src = [...views.keys()].find((view) => view.hasTab(id));
    const tab = src?.detachTab(id);
    if (tab) dest.adoptTab(tab);
  }

  // A tab torn off onto the desktop: a new Surf window at the drop point,
  // then (once it has mounted) the tab moves in, still on its page.
  const windowHost: DocumentWindowHost = {
    async open(request) {
      nextRect = request.rect;
      lastBuilt = null;
      try {
        await app.show();
      } finally {
        nextRect = null;
      }
      const dest = lastBuilt as SurfView | null;
      if (!dest) return;
      adoptTab(dest, request.tab);
      const win = views.get(dest);
      if (win && !dest.tabCount()) void closeWindow(win); // the tab was gone already
    },
  };

  const app = toolkitApp<SurfView>(
    context,
    { app: "surf", title: "Surf", width: 760, height: 520 },
    (window: Window) => {
      const view: SurfView = buildSurfView(window, {
        mintId: () => `surf-${++tabSeq}`,
        newWindow: () => void openWindow(),
        adopt: (request) => adoptTab(view, request.tab),
        windowHost,
        onEmpty: () => void closeWindow(window),
      });
      if (nextRect) view.place(nextRect);
      views.set(view, window);
      lastBuilt = view;
      return view;
    },
    // onClose: per-window teardown (engines + server-list subs). onQuit alone
    // misses windows already closed in a multi-instance app (#875 / #860).
    {
      onClose: (view) => {
        views.delete(view);
        view.dispose();
      },
      onQuit: (view) => {
        views.delete(view);
        view.dispose();
      },
    },
  );

  /** A fresh window with one tab, optionally pointed at `url`. */
  async function openWindow(url?: string | null): Promise<void> {
    lastBuilt = null;
    await app.show();
    const view = lastBuilt as SurfView | null;
    await view?.openTab(url);
  }

  /** A new tab in the frontmost window (a new window when none). */
  async function openInFront(url: string): Promise<void> {
    const view = app.active();
    if (!view) return openWindow(url);
    view.raise();
    await view.openTab(url);
  }

  async function show(opts?: { url?: string }): Promise<void> {
    ensureNetworkForBrowse();
    await openWindow(opts?.url);
  }

  async function openFile(entry?: { path?: string; file?: string }): Promise<void> {
    const url = entry?.path ? "file://" + entry.path : entry?.file;
    if (!url) return;
    await openInFront(url);
  }

  // yore:// scheme entry point (sdk/system/urls.js): a new tab in front.
  async function openUrl(url: unknown): Promise<void> {
    const raw = typeof url === "string" ? url : (url as { href?: string } | null)?.href || "";
    ensureNetworkForBrowse();
    await openInFront(raw);
  }

  // ── Scripting verbs (manifest `verbs:` — docs/cross-app-scripting.md) ──
  // They act on the focused tab of the frontmost window.
  function front(): SurfView {
    const inst = app.active();
    if (!inst) {
      throw new YoreError("No Surf window is open", "APP_NOT_RUNNING");
    }
    return inst;
  }

  async function open({ url }: { url: string }): Promise<void> {
    ensureNetworkForBrowse();
    const inst = app.active();
    if (!inst) return openWindow(url);
    inst.raise();
    await inst.navigate(url);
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
