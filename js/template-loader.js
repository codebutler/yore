// Template loader. App body markup lives in per-app `template.html` files
// (co-located with the app's JS under js/apps/<name>/) instead of being
// built up via createElement chains in JS — easier to edit,
// syntax-highlight, and reason about. Each .html file holds one or more
// <template id="tpl-*"> blocks.
//
//   const node = await loadTemplate('js/apps/calc/template.html', 'tpl-calc');
//   win.appendChild(node);   // node is a fresh DocumentFragment clone
//
// Files are fetched once and cached as parsed Documents so subsequent
// loads of the same file are synchronous (the call still returns a
// promise for API consistency).

import { applyIconMaskStyle } from "./lib/pc-ui-recipes/icon.js";

const docCache = new Map(); // url → Promise<Document>

async function loadDoc(url) {
  let p = docCache.get(url);
  if (p) return p;
  p = (async () => {
    const res = await fetch(url);
    if (!res.ok) throw new Error("Template fetch failed: " + res.status + " " + url);
    const text = await res.text();
    return new DOMParser().parseFromString(text, "text/html");
  })();
  docCache.set(url, p);
  return p;
}

// Returns a fresh clone of the template's content. Caller owns the
// returned node and can appendChild it directly. Any `<span class="px-icon
// px-foo">` inside is rewritten in-place via applyIconMaskStyle so the
// mask URL + currentColor tint are stamped inline (css/icons.css is gone,
// the per-icon `--icon` URL mapping lives in js/lib/pc-ui-recipes/icon.js
// now).
export async function loadTemplate(url, templateId) {
  const doc = await loadDoc(url);
  const tpl = doc.getElementById(templateId);
  if (!tpl) throw new Error(`Template "${templateId}" not found in ${url}`);
  const frag = /** @type {DocumentFragment} */ (tpl.content.cloneNode(true));
  stampIconMasks(frag);
  return frag;
}

// Walk every element in the fragment, find ones marked .px-icon, and
// extract the second `px-<name>` token to apply the mask inline.
function stampIconMasks(frag) {
  const nodes = frag.querySelectorAll(".px-icon");
  for (const el of nodes) {
    let iconName = null;
    for (const cls of el.classList) {
      if (cls === "px-icon") continue;
      if (cls.startsWith("px-")) {
        iconName = cls.slice(3);
        break;
      }
    }
    if (iconName) applyIconMaskStyle(/** @type {HTMLElement} */ (el), iconName);
  }
}
