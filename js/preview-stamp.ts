// PR-preview desktop stamp — the Windows-beta "evaluation copy" watermark.
// Renders branch / commit / build time in the bottom-right corner of the
// desktop, above the wallpaper but behind every window. Only active on
// PR-preview deploys: the deploy workflow writes `preview-stamp.json` at the
// preview root, and main.js only imports this module when the page is served
// from a /pr-preview/ subpath (or with the `?previewstamp=1` dev override).
// System chrome, not an app — light-DOM, globally-adopted CSS.

import { importCss } from "./css-import.ts";

export async function initPreviewStamp() {
  let stamp;
  try {
    // Resolve against this module so it finds the preview root under the
    // PR-preview subpath (or https://yore.computer/).
    const res = await fetch(new URL("../preview-stamp.json", import.meta.url), {
      cache: "no-store",
    });
    if (!res.ok) return;
    stamp = await res.json();
  } catch {
    return;
  }
  if (!stamp || typeof stamp !== "object") return;

  const sheet = await importCss(import.meta.url, "../css/preview-stamp.css");
  if (!document.adoptedStyleSheets.includes(sheet)) {
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }

  const el = document.createElement("div");
  el.className = "preview-stamp";
  const commit = stamp.commit ? String(stamp.commit).slice(0, 8) : "";
  const lines = [
    `PR Preview${stamp.pr ? ` #${stamp.pr}` : ""}`,
    `Evaluation copy. Build ${commit || "unknown"}`,
  ];
  for (const text of lines) {
    const line = document.createElement("div");
    line.textContent = text;
    el.appendChild(line);
  }
  // Live inside the virtual-desktop container so it's captured onto the cube
  // faces with the rest of the desktop. Insert it BEFORE #content (the window
  // layer) rather than appending: the stamp shares the window layer's
  // --z-desktop z-index, so DOM order is the tie-break — placing it ahead of
  // #content makes every window paint above the stamp, the same trick that
  // keeps windows above yore-desktop icons. Appending last would draw it OVER
  // the windows. Falls back to body if the container is absent.
  const screen = document.getElementById("yore-screen");
  const content = document.getElementById("content");
  if (screen && content && content.parentNode === screen) {
    screen.insertBefore(el, content);
  } else {
    (screen || document.body).appendChild(el);
  }
  pinInsideCanvasHost(el);
}

/**
 * Place the stamp when the desktop is a layoutsubtree canvas host.
 *
 * Inside such a canvas there is no viewport to be fixed to — Chromium
 * computes `position: fixed` (and `absolute`) as `static`, and positioned
 * offsets never reach layout. The screen composite instead DRAWS each direct
 * child at its computed left/top (`childDrawOrigin` in js/html-canvas.ts), so
 * a `bottom`-anchored layer has no origin to read and lands at 0,0 — the
 * stamp rendered across the top-left corner instead of above the taskbar.
 * Resolve `bottom` into an explicit `top` against the viewport, which the
 * canvas host exactly covers, and redo it on resize.
 */
function pinInsideCanvasHost(el: HTMLElement) {
  if (!document.documentElement.dataset.htmlCanvasHosts) return;
  const cs = getComputedStyle(el);
  const left = parseFloat(cs.left) || 0;
  const bottom = parseFloat(cs.bottom) || 0;
  const place = () => {
    el.style.left = `${left}px`;
    el.style.bottom = "auto";
    el.style.top = `${Math.max(0, (window.innerHeight || 0) - bottom - el.offsetHeight)}px`;
  };
  place();
  window.addEventListener("resize", place);
}
