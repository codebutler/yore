// defineApp — pc shell integration. Returns the standard `{ create }`
// factory pc's registry calls. Each create() opens a singleton
// cb-window via mountWindow, renders the component into it via the
// universal renderer, and tears the Solid root down on quit.

import { importCss } from "../../css-import.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { mountWindow } from "../../app-mount.js";
import { render } from "./renderer.js";
import { getSheets, registerSheet } from "./sheets.js";
import { activeWin } from "./active-win.js";
import { activeCss } from "./active-emotion.js";
import { makeEmotionInstance } from "./emotion-css.js";

registerSheet(importCss(import.meta.url, "../pc-ui-styles/app-body.css"));

export function defineApp(cfg) {
  return {
    create() {
      let win = /** @type {HTMLElement|null} */ (null);
      let container = /** @type {HTMLElement|null} */ (null);
      let dispose = /** @type {(() => void)|null} */ (null);

      function isVisible() {
        return !!(
          win &&
          win.isConnected &&
          !win.classList.contains("minimized") &&
          !(/** @type {HTMLElement} */ (win).dataset.closed)
        );
      }

      async function show() {
        await mountWindow({
          app: cfg.id,
          title: cfg.title,
          singleton: true,
          minimized: cfg.minimized ?? true,
          noResize: cfg.noResize ?? true,
          noMaximize: cfg.noMaximize ?? true,
          noMinimize: cfg.noMinimize,
          utility: cfg.utility,
          alwaysOnTop: cfg.alwaysOnTop,
          noTaskButton: cfg.noTaskButton,
          dragAnywhere: cfg.dragAnywhere,
          center: cfg.center,
          minWidth: cfg.minWidth,
          minHeight: cfg.minHeight,
          isolated: true,
          width: cfg.size?.[0],
          height: cfg.size?.[1],
          styles: [...getSheets(), ...(cfg.styles ?? [])],
          body: () => {
            container = document.createElement("div");
            container.classList.add("pcui-app-body");
            return container;
          },
          setup: (w) => {
            win = w;
            activeWin.current = w;
            // Per-window emotion instance with `container` set to the
            // cb-body shadow root, so widget-generated CSS rules are
            // inserted INSIDE the shadow (where the widget DOM lives).
            activeCss.current = makeEmotionInstance(/** @type {any} */ (w).$root);
            try {
              dispose = render(() => cfg.component(), container);
            } finally {
              activeWin.current = null;
              activeCss.current = null;
            }
          },
        });
        showWindowGroup(win);
      }

      function hide() {
        if (win) hideWindowGroup(win);
      }

      function onQuit() {
        // dispose runs all onCleanup callbacks in the Solid tree
        // (keyboard handler, canvas effects, webview cleanup, …).
        if (dispose) dispose();
        dispose = null;
        win = null;
        container = null;
      }

      return { show, hide, isVisible, onQuit };
    },
  };
}
