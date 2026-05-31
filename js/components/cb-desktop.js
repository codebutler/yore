// cb-desktop family — passive custom-element registrations only. The
// CSS rules and the DOM-stamping helpers (Desktop + DesktopIcon) live
// in the Desktop pc-ui widget at js/lib/pc-ui-dom/widgets/desktop.js;
// this file just keeps the tag names registered so:
//   - the dozens of `cb-desktop` / `cb-desktop-icon` selectors across
//     window-manager, file-picker, walls/arkanoid/invaders/snow,
//     desktop-obstacles, crosshair, the global pointerdown deselect
//     handler, and the desktop module's own DOM queries keep matching;
//   - the static `<cb-desktop>` tag stamped in index.html upgrades to
//     a real (Inert) custom element on parse.
//
// <cb-desktop>      — host for desktop icons. Fixed full-viewport layer
//                     below windows, above the canvas-grid background.
// <cb-desktop-icon> — one icon, positioned absolutely from VFS {x, y}.

class Inert extends HTMLElement {}
customElements.define("cb-desktop", class extends Inert {});
customElements.define("cb-desktop-icon", class extends Inert {});
