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
const thinRecipes = (
  Object.entries(RECIPE_DEFAULTS) as [PaintRecipe, { paint: { scrollbar?: string } }][]
)
  .filter(([, defaults]) => defaults.paint.scrollbar === "thin")
  .map(([recipe]) => `[data-yore-recipe="${recipe}"]`);
const THIN = [`[data-yore-scrollbar="thin"]`, `[data-yore-scrollbars="thin"]`, ...thinRecipes];
const thin = (part: string) =>
  [...THIN.map((selector) => `${selector}${part}`), `[data-yore-scrollbars="thin"] ${part}`].join(
    ",\n",
  );

const rule = (opacity: string) => `1px solid ${opacity}`;

// Inside a paper window's body (a shadow root under the frame host). The
// frame sets --paper-thumb from its palette (window-frame-renderer.ts).
const PAPER = `:host-context(.yore-window[skin="paper"]) `;
const PAPER_INACTIVE = `:host-context(.yore-window[skin="paper"]:not(.active)) `;

// Phone/touch slim scrollbars: apply both in light DOM (`html.mobile`) and
// inside every window's shadow root (`:host-context(html.mobile)`).
const mobile = (part: string) => `html.mobile ${part},\n:host-context(html.mobile) ${part}`;
const mobileThin = (part: string) =>
  [
    ...THIN.flatMap((selector) => [
      `html.mobile ${selector}${part}`,
      `:host-context(html.mobile) ${selector}${part}`,
    ]),
    `html.mobile [data-yore-scrollbars="thin"] ${part}`,
    `:host-context(html.mobile) [data-yore-scrollbars="thin"] ${part}`,
    `:host-context(html.mobile .yore-window[skin="paper"]) ${part}`,
  ].join(",\n");

export const SCROLLBAR_CSS = `
::-webkit-scrollbar { width: ${String(S.size)}px; height: ${String(S.size)}px; }
/* Only the natural-direction buttons show: decrement at the start,
   increment at the end. */
::-webkit-scrollbar-button:start:increment,
::-webkit-scrollbar-button:end:decrement { display: none; }
::-webkit-scrollbar-button:vertical:start:decrement,
::-webkit-scrollbar-button:vertical:end:increment {
  display: block; height: ${String(S.size)}px; background-position: center; background-repeat: no-repeat;
}
::-webkit-scrollbar-button:horizontal:start:decrement,
::-webkit-scrollbar-button:horizontal:end:increment {
  display: block; width: ${String(S.size)}px; background-position: center; background-repeat: no-repeat;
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
${thin("::-webkit-scrollbar")} { width: ${String(S.thinSize)}px; height: ${String(S.thinSize)}px; }
${thin("::-webkit-scrollbar-button:vertical:start:decrement")},
${thin("::-webkit-scrollbar-button:vertical:end:increment")} { height: ${String(S.thinSize)}px; }
${thin("::-webkit-scrollbar-button:horizontal:start:decrement")},
${thin("::-webkit-scrollbar-button:horizontal:end:increment")} { width: ${String(S.thinSize)}px; }
${PAPER}::-webkit-scrollbar { width: ${String(S.paper.size)}px; height: ${String(S.paper.size)}px; }
${PAPER}::-webkit-scrollbar-button:vertical:start:decrement,
${PAPER}::-webkit-scrollbar-button:vertical:end:increment { height: ${String(S.paper.size)}px; }
${PAPER}::-webkit-scrollbar-button:horizontal:start:decrement,
${PAPER}::-webkit-scrollbar-button:horizontal:end:increment { width: ${String(S.paper.size)}px; }
${PAPER}::-webkit-scrollbar-thumb { background: var(--paper-thumb); }
${PAPER}::-webkit-scrollbar-thumb:hover {
  background: var(--paper-thumb); filter: brightness(${String(S.paper.thumbHoverBrightness)});
}
${PAPER_INACTIVE}::-webkit-scrollbar-track,
${PAPER_INACTIVE}::-webkit-scrollbar-corner,
${PAPER_INACTIVE}::-webkit-scrollbar-thumb,
${PAPER_INACTIVE}::-webkit-scrollbar-button {
  background: transparent; background-image: none; border-color: transparent;
}
${mobile("::-webkit-scrollbar")},
${mobileThin("::-webkit-scrollbar")} {
  width: ${String(S.mobileSize)}px;
  height: ${String(S.mobileSize)}px;
}
${mobile("::-webkit-scrollbar-button:vertical:start:decrement")},
${mobile("::-webkit-scrollbar-button:vertical:end:increment")},
${mobile("::-webkit-scrollbar-button:horizontal:start:decrement")},
${mobile("::-webkit-scrollbar-button:horizontal:end:increment")},
${mobileThin("::-webkit-scrollbar-button:vertical:start:decrement")},
${mobileThin("::-webkit-scrollbar-button:vertical:end:increment")},
${mobileThin("::-webkit-scrollbar-button:horizontal:start:decrement")},
${mobileThin("::-webkit-scrollbar-button:horizontal:end:increment")} {
  display: none;
  width: 0;
  height: 0;
}
${mobile("::-webkit-scrollbar-track")},
${mobile("::-webkit-scrollbar-corner")} {
  background: transparent;
  border: 0;
}
${mobile("::-webkit-scrollbar-thumb")} {
  border-radius: ${String(S.mobileThumbRadius)}px;
}
`;
