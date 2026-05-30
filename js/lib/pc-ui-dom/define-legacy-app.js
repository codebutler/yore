// defineLegacyApp — pc-ui factory wrapper for apps that haven't migrated
// to the declarative widget tree yet. Calls mountWindow directly (rather
// than routing through defineApp's Solid render) so the full mountWindow
// manifest surface — `document: {...}`, `instanceKey`, `sticky`,
// `noTaskButton`, etc. — passes through verbatim. Legacy apps build DOM
// imperatively in their `body`/`setup` callbacks, so the Solid render
// isn't needed.
//
// Two modes:
//
//  1. Singleton (default): defineLegacyApp owns the show/hide/isVisible/
//     onQuit lifecycle. The first show() mounts the window; subsequent
//     calls just bring it forward. Pass `expose(inst)` to surface
//     openFile / openUrl / etc. on the returned instance.
//
//  2. Multi-instance (`mode: "multi-instance"`): the app does its own
//     window management. defineLegacyApp just wraps the caller's `api`
//     object in a create() factory. Use for apps that mount one window
//     per file (text/page/sheet/paint/slide), per folder (filer), or
//     per peer (stickies, buddies IM), or that always open a fresh
//     window per launch (surf).

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";

/**
 * @param {{
 *   id: string,
 *   title: string,
 *   body?: (() => Node | Promise<Node>) | Node,
 *   setup?: (win: HTMLElement, root: HTMLElement) => any,
 *   expose?: (instance: { show: any, hide: any, isVisible: any, onQuit: any })
 *     => Record<string, any> | undefined,
 *   mode?: "singleton" | "multi-instance",
 *   api?: Record<string, any>,
 *   [k: string]: any,
 * }} manifest
 */
export function defineLegacyApp(manifest) {
  if (manifest.mode === "multi-instance") {
    if (!manifest.api) throw new Error("defineLegacyApp(multi-instance): `api` required");
    const api = manifest.api;
    // Accept api as either an object (singleton api) or a factory
    // function (fresh closure per create() call — matches the
    // registry's lazy-instantiation contract for apps that hold per-
    // instance state in their closure).
    return {
      create: () => (typeof api === "function" ? api() : api),
    };
  }

  const { id, expose, mode: _mode, api: _api, ...mountArgs } = manifest;

  return {
    create() {
      let win = /** @type {HTMLElement | null} */ (null);

      async function show() {
        if (!win || !win.isConnected) {
          win = await mountWindow({
            singleton: true,
            isolated: true,
            ...mountArgs,
            app: id,
          });
        }
        showWindowGroup(win);
      }

      function hide() {
        if (win) hideWindowGroup(win);
      }

      function isVisible() {
        const w = win || getSingletonWindow(id);
        return !!(w && !w.classList.contains("minimized") && !w.dataset.closed);
      }

      function onQuit() {
        win = null;
      }

      const inst = { show, hide, isVisible, onQuit };
      const extras = expose ? expose(inst) || {} : {};
      return { ...inst, ...extras };
    },
  };
}
