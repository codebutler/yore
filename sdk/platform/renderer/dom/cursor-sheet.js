// The browser's custom cursors, from the cursor table (../cursor-set.js).
// `--cursor-<name>` holds each cursor's absolute URL, hotspot and keyword
// fallback, flipped for the dark theme; widgets write
// `cursor: var(--cursor-<name>, <name>)` (css-cursor.ts), and custom
// properties reach every window body's shadow root by inheritance. The URLs
// are absolute because a url() inside a custom property resolves where the
// property is used, which would lose a subpath deploy's prefix.
//
// Plain JavaScript: boot.js installs it before any TypeScript loads.

import { CURSOR_SET, cursorImageUrl } from "../cursor-set.js";

function declarations(scheme, only) {
  let body = "";
  for (const [name, entry] of Object.entries(CURSOR_SET)) {
    if (only && !only(entry)) continue;
    const [x, y] = entry.hotspot;
    body += `--cursor-${name}:url("${cursorImageUrl(name, scheme)}") ${x} ${y}, ${name};`;
  }
  return body;
}

/** The cursor sheet's text. */
export function cursorSheetCss() {
  return `:root{${declarations("light")}}
@media (prefers-color-scheme: dark){:root{${declarations("dark", (entry) => entry.dark)}}}
:root, html, body { cursor: var(--cursor-default); }
a[href], button, summary, label[for],
input[type="submit"], input[type="reset"], input[type="button"],
input[type="checkbox"], input[type="radio"],
select, [role="button"], [role="link"], [role="menuitem"], [role="tab"] {
  cursor: var(--cursor-pointer);
}
input[type="text"], input[type="search"], input[type="email"],
input[type="password"], input[type="url"], input[type="tel"],
input[type="number"], input:not([type]),
textarea, [contenteditable="true"], [contenteditable=""] {
  cursor: var(--cursor-text);
}
button:disabled, select:disabled, input:disabled, textarea:disabled,
[aria-disabled="true"] {
  cursor: var(--cursor-not-allowed);
}`;
}

/** Put the cursor sheet in the document, once. The interactive-control rules
 *  override the browser's own pointer and text cursors, which would otherwise
 *  mask the inherited arrow. They go right after main.css, where the
 *  stylesheet they replace was imported; boot.js may run before the parser
 *  has reached that link, and then they go at the end of the head. */
export function installCursorSheet(document) {
  if (document.querySelector("style[data-yore-cursors]")) return;
  const style = document.createElement("style");
  style.setAttribute("data-yore-cursors", "");
  style.textContent = cursorSheetCss();
  const main = document.querySelector('link[rel="stylesheet"][href$="styles/main.css"]');
  if (main) main.after(style);
  else document.head.append(style);
}
