// <cb-desktop> — host for desktop icons. Fixed full-viewport layer
// below windows, above the canvas-grid background.
// <cb-desktop-icon> — one icon, positioned absolutely from VFS {x, y}.

class CbDesktop extends HTMLElement {}
class CbDesktopIcon extends HTMLElement {}
customElements.define('cb-desktop', CbDesktop);
customElements.define('cb-desktop-icon', CbDesktopIcon);
