// Early failure presentation is JavaScript so it works before SW TypeScript control.
/** @param {string} title
 * @param {string} detail */
export function showBootFailure(title, detail) {
  // boot.js is a <head> script, so the early failures (no serviceWorker at
  // all; register() rejecting in a microtask) land while the parser hasn't
  // reached <body> yet — `document.body` is still null and the panel used to
  // die on `null.innerHTML`, leaving a blank white page. Defer until there's
  // a body to mount into.
  // lib.dom assumes body exists; this module also runs during head parsing.
  const hasBody = () => Boolean(document.body);
  if (!hasBody()) {
    document.addEventListener(
      "DOMContentLoaded",
      () => {
        showBootFailure(title, detail);
      },
      {
        once: true,
      },
    );
    return;
  }
  document.body.innerHTML = "";
  const box = document.createElement("div");
  box.style.cssText =
    "position:fixed;inset:0;display:flex;flex-direction:column;align-items:center;" +
    "justify-content:center;gap:12px;background:#000;color:#aaa;" +
    "font-family:monospace;font-size:14px;text-align:center;padding:24px;z-index:2147483647";
  const h = document.createElement("div");
  h.textContent = title;
  h.style.cssText = "color:#fff;font-size:18px";
  const p = document.createElement("div");
  p.textContent = detail;
  p.style.maxWidth = "60ch";
  box.append(h, p);
  document.body.append(box);
}
