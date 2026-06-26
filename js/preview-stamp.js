// PR-preview desktop stamp — the Windows-beta "evaluation copy" watermark.
// Renders branch / commit / build time in the bottom-right corner of the
// desktop, above the wallpaper but behind every window. Only active on
// PR-preview deploys: the deploy workflow writes `preview-stamp.json` at the
// preview root, and main.js only imports this module when the page is served
// from a /pr-preview/ subpath (or with the `?previewstamp=1` dev override).
// System chrome, not an app — light-DOM, globally-adopted CSS.

import { importCss } from "./css-import.js";

export async function initPreviewStamp() {
  let stamp;
  try {
    // Resolve against this module so it finds the preview root under the
    // /pc/pr-preview/pr-<N>/ subpath.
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
  // faces with the rest of the desktop (falls back to body if absent).
  (document.getElementById("cb-screen") || document.body).appendChild(el);
}
