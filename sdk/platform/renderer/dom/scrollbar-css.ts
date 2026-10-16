// The DOM's WebKit scroll bar sheet, generated from SCROLLBAR_DEFAULTS (the
// values the Skia painter draws). Every scroller in the document and in
// each window body gets it; a content iframe embeds it as a <style>.
//
// The chevrons are the theme's `--scrollbar-arrow-*` images, generated from
// SCROLLBAR_CHEVRONS in the foreground colour (build-theme-colors.mjs).

import type { PaintRecipe } from "../types.ts";
import { SCROLLBAR_DEFAULTS as S } from "../scrollbar-defaults.ts";
import { RECIPE_DEFAULTS } from "../widget-defaults.ts";
import { cssColor as color } from "./css-color.ts";

// The compact face: a node marked thin (Widget.thinScrollbar), every
// scroller inside a thin scope (thinScrollbarScope), and recipes whose
// typed defaults are thin.
const thinRecipes = (Object.entries(RECIPE_DEFAULTS) as [PaintRecipe, { paint: { scrollbar?: string } }][])
  .filter(([, defaults]) => defaults.paint.scrollbar === "thin")
  .map(([recipe]) => `[data-yore-recipe="${recipe}"]`);
const THIN = [`[data-yore-scrollbar="thin"]`, `[data-yore-scrollbars="thin"]`, ...thinRecipes];
const thin = (part: string) =>
  [
    ...THIN.map((selector) => `${selector}${part}`),
    `[data-yore-scrollbars="thin"] ${part}`,
  ].join(",\n");

const rule = (opacity: string) => `1px solid ${opacity}`;

// Inside a paper window's body (a shadow root under the frame host). The
// frame sets --paper-thumb from its palette (window-frame-renderer.ts).
const PAPER = `:host-context(.yore-window[skin="paper"]) `;
const PAPER_INACTIVE = `:host-context(.yore-window[skin="paper"]:not(.active)) `;

export const SCROLLBAR_CSS = `
::-webkit-scrollbar { width: ${S.size}px; height: ${S.size}px; }
/* Only the natural-direction buttons show: decrement at the start,
   increment at the end. */
::-webkit-scrollbar-button:start:increment,
::-webkit-scrollbar-button:end:decrement { display: none; }
::-webkit-scrollbar-button:vertical:start:decrement,
::-webkit-scrollbar-button:vertical:end:increment {
  display: block; height: ${S.size}px; background-position: center; background-repeat: no-repeat;
}
::-webkit-scrollbar-button:horizontal:start:decrement,
::-webkit-scrollbar-button:horizontal:end:increment {
  display: block; width: ${S.size}px; background-position: center; background-repeat: no-repeat;
}
::-webkit-scrollbar-button:vertical:start:decrement { background-image: var(--scrollbar-arrow-up); }
::-webkit-scrollbar-button:vertical:end:increment { background-image: var(--scrollbar-arrow-down); }
::-webkit-scrollbar-button:horizontal:start:decrement { background-image: var(--scrollbar-arrow-left); }
::-webkit-scrollbar-button:horizontal:end:increment { background-image: var(--scrollbar-arrow-right); }
::-webkit-scrollbar-track { background: ${color(S.track)}; }
::-webkit-scrollbar-track:vertical { border-left: ${rule(color(S.trackRule))}; }
::-webkit-scrollbar-track:horizontal { border-top: ${rule(color(S.trackRule))}; }
::-webkit-scrollbar-corner {
  background: ${color(S.track)};
  border-left: ${rule(color(S.trackRule))};
  border-top: ${rule(color(S.trackRule))};
}
::-webkit-scrollbar-thumb { background: ${color(S.thumb)}; }
::-webkit-scrollbar-thumb:hover { background: ${color(S.thumbHover)}; }
::-webkit-scrollbar-button { background-color: ${color(S.button)}; }
::-webkit-scrollbar-button:hover { background-color: ${color(S.buttonHover)}; }
::-webkit-scrollbar-button:vertical:start:decrement {
  border-left: ${rule(color(S.buttonRule))}; border-bottom: ${rule(color(S.buttonRule))};
}
::-webkit-scrollbar-button:vertical:end:increment {
  border-left: ${rule(color(S.buttonRule))}; border-top: ${rule(color(S.buttonRule))};
}
::-webkit-scrollbar-button:horizontal:start:decrement {
  border-top: ${rule(color(S.buttonRule))}; border-right: ${rule(color(S.buttonRule))};
}
::-webkit-scrollbar-button:horizontal:end:increment {
  border-top: ${rule(color(S.buttonRule))}; border-left: ${rule(color(S.buttonRule))};
}
${thin("::-webkit-scrollbar")} { width: ${S.thinSize}px; height: ${S.thinSize}px; }
${thin("::-webkit-scrollbar-button:vertical:start:decrement")},
${thin("::-webkit-scrollbar-button:vertical:end:increment")} { height: ${S.thinSize}px; }
${thin("::-webkit-scrollbar-button:horizontal:start:decrement")},
${thin("::-webkit-scrollbar-button:horizontal:end:increment")} { width: ${S.thinSize}px; }
[data-yore-scrollbar="none"]::-webkit-scrollbar { display: none; }
${PAPER}::-webkit-scrollbar { width: ${S.paper.size}px; height: ${S.paper.size}px; }
${PAPER}::-webkit-scrollbar-button:vertical:start:decrement,
${PAPER}::-webkit-scrollbar-button:vertical:end:increment { height: ${S.paper.size}px; }
${PAPER}::-webkit-scrollbar-button:horizontal:start:decrement,
${PAPER}::-webkit-scrollbar-button:horizontal:end:increment { width: ${S.paper.size}px; }
${PAPER}::-webkit-scrollbar-thumb { background: var(--paper-thumb); }
${PAPER}::-webkit-scrollbar-thumb:hover {
  background: var(--paper-thumb); filter: brightness(${S.paper.thumbHoverBrightness});
}
${PAPER_INACTIVE}::-webkit-scrollbar-track,
${PAPER_INACTIVE}::-webkit-scrollbar-corner,
${PAPER_INACTIVE}::-webkit-scrollbar-thumb,
${PAPER_INACTIVE}::-webkit-scrollbar-button {
  background: transparent; background-image: none; border-color: transparent;
}
`;
