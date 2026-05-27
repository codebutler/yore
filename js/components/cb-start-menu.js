// <cb-start-menu> — modal Start menu, mounted ad-hoc by start-menu.js.
// Structural element only; the menu's contents are built in start-menu.js
// from vfs.list('/Apps').

class CbStartMenu extends HTMLElement {}
customElements.define("cb-start-menu", CbStartMenu);
