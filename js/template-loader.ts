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

const docCache = new Map(); // url → Promise<Document>

async function loadDoc(url: RequestInfo | URL) {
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
// returned node and can appendChild it directly.
export async function loadTemplate(url: string, templateId: string) {
  const doc = await loadDoc(url);
  const tpl = doc.getElementById(templateId);
  if (!tpl) throw new Error(`Template "${templateId}" not found in ${url}`);
  return tpl.content.cloneNode(true);
}
