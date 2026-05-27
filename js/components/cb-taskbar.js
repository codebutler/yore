// Custom elements that make up the bottom taskbar. One file per related
// element family (matching cb-window.js and the old cb-dock-icon.js).
//
//   <cb-taskbar>          structural — host. initTaskbar() stamps the
//                         children: start button, task button strip,
//                         tray, clock.
//     <cb-start-button>   click → open/close <cb-start-menu>
//     <div .cb-tasks>     container for <cb-task-button> elements
//     <cb-tray>           container for <cb-tray-icon> elements
//     <cb-clock>          ticks every second
//
//   <cb-task-button title="…" data-target="…">
//     stamps an inner glyph + label; click → wired in task-buttons.js
//
//   <cb-tray-icon id="…">
//     stamps inner glyph; attention state via attribute

import { paintGlyph } from "../icon-glyph.js";

class Inert extends HTMLElement {}
customElements.define("cb-taskbar", class extends Inert {});
// cb-tray starts in the .is-empty state — collapsed strip with no
// border or padding. The first icon registered via tray.add removes
// the class and the container expands open. `.bootstrapping` suppresses
// transitions during initial boot (tray.flushPending clears it once
// the synchronous registrations have painted).
customElements.define(
  "cb-tray",
  class extends HTMLElement {
    connectedCallback() {
      this.classList.add("is-empty");
      this.classList.add("bootstrapping");
    }
  },
);

class CbStartButton extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    // Apple command symbol — sourced from img/icons/hackernoon/regular/
    // command.svg via the .px-command mask class so it tints with
    // currentColor like every other icon.
    const inner = document.createElement("span");
    inner.className = "cb-start-label px-icon px-command";
    this.appendChild(inner);
    this.setAttribute("aria-label", "Start menu");
    this.dataset.tooltip = "Start menu";
    // Click handler is wired in taskbar/index.js so this file stays
    // structural (no menu dependency here).
  }
}
customElements.define("cb-start-button", CbStartButton);

// Show Desktop — Win-style toggle that minimizes every visible window
// (snapshotting them) and restores the same set on next click. Click
// behavior wired in taskbar/show-desktop.js.
class CbShowDesktop extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    const inner = document.createElement("span");
    inner.className = "cb-show-desktop-glyph px-icon px-grid-2x2";
    this.appendChild(inner);
    this.setAttribute("aria-label", "Show desktop");
    this.dataset.tooltip = "Show desktop";
  }
}
customElements.define("cb-show-desktop", CbShowDesktop);

// Pinned-app icon in the Quick Launch strip (lives between the start
// button and the task buttons). Glyph-only (no label) like a tray icon;
// click handler + tooltip wired in taskbar/quick-launch.js.
class CbQuickLaunchIcon extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    const inner = document.createElement("span");
    inner.className = "cb-glyph cb-ql-glyph";
    this.appendChild(inner);
  }
}
customElements.define("cb-quick-launch-icon", CbQuickLaunchIcon);

class CbTaskButton extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    const glyph = document.createElement("span");
    glyph.className = "cb-task-glyph";
    this.appendChild(glyph);
    const inner = document.createElement("span");
    inner.className = "cb-task-label";
    inner.textContent = this.getAttribute("label") || "";
    this.appendChild(inner);
  }
  setLabel(text) {
    const el = this.querySelector(".cb-task-label");
    if (el) el.textContent = text;
  }
  // Accepts any spec paintGlyph understands: a px-* class string,
  // a { base, overlay? } composed spec, a { img } blueprint raster, or
  // an { avatarImg } full-color raster (Buddies identicons). Null/empty
  // clears the slot — it still occupies its reserved width for layout
  // stability.
  setIcon(glyph) {
    const el = this.querySelector(".cb-task-glyph");
    if (!el) return;
    el.className = "cb-task-glyph";
    el.replaceChildren();
    if (!glyph) return;
    if (typeof glyph === "string") {
      el.classList.add("px-icon", glyph);
      return;
    }
    paintGlyph(el, glyph);
  }
}
customElements.define("cb-task-button", CbTaskButton);

class CbTrayIcon extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    const inner = document.createElement("span");
    inner.className = "cb-tray-glyph";
    this.appendChild(inner);
    // Optional pulsing attention dot, hidden until attribute set.
    const dot = document.createElement("span");
    dot.className = "cb-tray-dot";
    this.appendChild(dot);
    // Optional Winamp-style EQ bars overlay (bottom-right corner), shown
    // while [playing]. Three independently-animated vertical bars.
    const eq = document.createElement("span");
    eq.className = "cb-tray-eq";
    eq.appendChild(document.createElement("i"));
    eq.appendChild(document.createElement("i"));
    eq.appendChild(document.createElement("i"));
    this.appendChild(eq);
  }
}
customElements.define("cb-tray-icon", CbTrayIcon);

class CbClock extends HTMLElement {
  connectedCallback() {
    if (this._built) return;
    this._built = true;
    this._time = document.createElement("span");
    this._time.className = "cb-clock-time";
    this._date = document.createElement("span");
    this._date.className = "cb-clock-date";
    this.appendChild(this._time);
    this.appendChild(this._date);
  }
  setTime(t) {
    if (this._time) this._time.textContent = t;
  }
  setDate(d) {
    if (this._date) this._date.textContent = d;
  }
}
customElements.define("cb-clock", CbClock);
