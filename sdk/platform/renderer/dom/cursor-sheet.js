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

/** @import { CursorEntry } from "../cursor-set.js" */

/** @param {"light"|"dark"} scheme
 * @param {(entry:CursorEntry)=>boolean|undefined} [only] */
function declarations(scheme, only) {
  let body = "";
  for (const [name, entry] of Object.entries(CURSOR_SET)) {
    if (only && !only(entry)) continue;
    const [x, y] = entry.hotspot;
    body += `--cursor-${name}:url("${cursorImageUrl(name, scheme)}") ${String(x)} ${String(y)}, ${name};`;
  }
  return body;
}

/** The cursor sheet's text. */
export function cursorSheetCss() {
  return `:root{${declarations("light")}}
@media (prefers-color-scheme: dark){:root:not([data-color-scheme="light"]){${declarations("dark", (entry) => entry.dark)}}}
:root[data-color-scheme="dark"]{${declarations("dark", (entry) => entry.dark)}}
:root, html, body { cursor: var(--cursor-default); }`;
}

/** Put the cursor sheet in the document once, before the toolkit base sheets
 * are inserted ahead of it. boot.js runs before the parser finishes <head>.
 *
 *  A control's own cursor (a button's pointer, a field's text bar) is its
 *  recipe's, written inline by the renderer as Skia draws it. The rules
 *  cursors.css kept for `a[href], button, [role=…]` and text fields never
 *  reached a window body's shadow root, and no element outside one took
 *  its cursor from them, so they went. */
/** @param {Document} document */
export function installCursorSheet(document) {
  if (document.querySelector("style[data-yore-cursors]")) return;
  const style = document.createElement("style");
  style.setAttribute("data-yore-cursors", "");
  style.textContent = cursorSheetCss();
  document.head.append(style);
}
