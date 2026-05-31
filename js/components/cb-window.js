// cb-window family — passive custom-element registrations only. The
// chrome stamping + drag/resize/collapse/activation/setKeyHandler/setTitle
// logic that used to live here was absorbed into the Window pc-ui widget
// (`js/lib/pc-ui-dom/widgets/window.js`) when the OS chrome was migrated
// off CSS files and into emotion-injected globals.
//
// What this file still does:
//   1. Defines the `cb-window` / `cb-titlebar` / `cb-body` /
//      `cb-statusbar` / `cb-resize` custom elements as Inert markers
//      so the browser upgrades them when the Window widget stamps them
//      via createElement, AND so the dozens of `cb-window[app="…"]` /
//      `cb-window[group="…"]` / `cb-window:not(.minimized)` selectors
//      sprinkled across layout, taskbar, app, and chrome modules
//      continue to match.
//   2. Wires registerWindow / unregisterWindow into cb-window's
//      connect/disconnect lifecycle — these used to live in the chrome
//      class. The window manager still owns "which windows currently
//      exist".
//   3. Defines the click delegators for cb-close / cb-minimize /
//      cb-maximize / cb-collapse: each forwards into window-actions.js
//      (closeWindow / minimizeWindow / toggleMaximize / toggleCollapse).
//      The button GLYPH is painted entirely by CSS (the global
//      injectGlobal block in the Window widget) — these elements are
//      just the clickable target.
//
// Back-compat re-exports below keep import paths the same for the small
// number of system-side modules (`window-actions.js`, share dialogs,
// etc.) that historically imported window-manager utilities from this
// file. New code should import directly from `./window-manager/index.js`
// or `./window-clusters.js`.

import {
  bringToFront,
  focusPrevious,
  notifyWindowDeactivated,
  registerWindow,
  removeFromActiveStack,
  unregisterWindow,
} from "../window-manager/index.js";
import {
  reflowCluster,
  restoreClusterDocks,
  restoreClusterOpenState,
  saveClusterOpenState,
} from "../window-clusters.js";
import { closeWindow, minimizeWindow, toggleMaximize } from "../window-actions.js";

// Public re-exports kept for back-compat with current import sites
// (dock.js, windows.js, share-dialogs.js, etc.). New code should import
// from window-manager / window-clusters directly.
export {
  bringToFront as activateWindow,
  focusPrevious,
  notifyWindowDeactivated,
  removeFromActiveStack,
  reflowCluster,
  restoreClusterDocks,
  restoreClusterOpenState,
  saveClusterOpenState,
};

// Pure structural elements: no behavior, just need a tag binding so the
// browser upgrades them properly and CSS tag selectors target known names.
class Inert extends HTMLElement {}

// cb-window's only behavior is to register itself with the window
// manager when it enters the DOM and unregister when it leaves — the
// chrome stamping + gesture wiring lives in the Window widget (called
// by mountWindow before the element is appended). connectedCallback
// fires after appendChild, so registration is guaranteed to land
// regardless of whether the widget chose to delay any setup.
class CbWindow extends Inert {
  connectedCallback() {
    registerWindow(this);
  }
  disconnectedCallback() {
    unregisterWindow(this);
  }
}

customElements.define("cb-window", CbWindow);
customElements.define("cb-titlebar", class extends Inert {});
customElements.define("cb-body", class extends Inert {});
// cb-toolbar is no longer a custom element — the Toolbar / ToolButton /
// MenuButton pc-ui widgets in js/lib/pc-ui-dom/widgets/toolbar.js stamp
// plain <div>/<button> elements with class names instead.
customElements.define("cb-statusbar", class extends Inert {});
customElements.define("cb-resize", class extends Inert {});

// Click delegators: walk up to closest cb-window and call into the
// window-actions module. The button glyph is drawn entirely by CSS
// — these elements are just the clickable target.

function delegator(tag, action) {
  class El extends HTMLElement {
    connectedCallback() {
      if (this._wired) return;
      this._wired = true;
      this.addEventListener("click", (e) => {
        e.stopPropagation();
        const win = this.closest("cb-window");
        if (win) action(win, this);
      });
    }
  }
  customElements.define(tag, El);
}

delegator("cb-close", (win) => closeWindow(win));
delegator("cb-minimize", (win) => minimizeWindow(win));
delegator("cb-maximize", (win) => toggleMaximize(win));
delegator("cb-collapse", (win) => /** @type {any} */ (win).toggleCollapse());
