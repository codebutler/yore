// Style recipes for the desktop surface — exact v1 parity values ported from
// css/cb-desktop-icon.css + the .cb-glyph / .cb-alias-glyph / .cb-shared-glyph
// rules in css/base.css. Emotion StyleObjects only; no cb-*/px-* classnames.
import { defineRecipe, defineSlotRecipe } from "pc-ui";
import type { StyleObject } from "pc-ui";

const ICON_W = 88;

/**
 * One desktop icon tile (cb-desktop-icon): an 88px column, glyph over a
 * centered label, absolutely positioned by the section layout (right/top
 * anchored). Selection ring is applied imperatively via BoxController.setStyle
 * in a createEffect so drag moves and marquee updates update the element without
 * a full list re-render. Hover/focus stay native.
 */
export const desktopIconStyle: StyleObject = {
  position: "absolute",
  width: `${ICON_W}px`,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  gap: "2px",
  padding: "4px",
  pointerEvents: "auto",
  color: "rgb(var(--c-fg) / 0.85)",
  fontFamily: '"VT323", monospace',
  fontSize: "13px",
  letterSpacing: "0.03em",
  cursor: "var(--cursor-pointer)",
  userSelect: "none",
  outline: "none",
};

export const desktopIconRecipe = defineRecipe({
  baseStyle: desktopIconStyle,
  variants: {},
  defaultProps: {},
});

/**
 * The glyph stack inside a tile (.cb-desktop-glyph): a 32px box centering a
 * 28px icon. Slots: wrap (the 32px box) / alias (the corner-arrow badge) /
 * shared (the corner-share badge) / fallback (the mini-window when no glyph).
 */
export const desktopGlyphRecipe = defineSlotRecipe({
  slots: ["wrap", "alias", "shared", "fallback"],
  baseStyle: {
    wrap: {
      position: "relative",
      width: "32px",
      height: "32px",
      display: "flex",
      alignItems: "center",
      justifyContent: "center",
      flex: "0 0 auto",
      color: "rgb(var(--c-accent) / 0.85)",
    },
    // Alias arrow — a bordered box pinned lower-left with a pixel-art corner
    // arrow (verbatim data-URI from css/base.css .cb-alias-glyph::after).
    alias: {
      position: "absolute",
      left: "-2px",
      bottom: "-2px",
      width: "9px",
      height: "9px",
      background: "var(--bg-window)",
      border: "1px solid rgb(var(--c-fg) / 0.7)",
      backgroundImage:
        "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 7 7' shape-rendering='crispEdges'><path d='M1 1h5v5H5V3L2 6 1 5l3-3H1z' fill='%23284870'/></svg>\")",
      backgroundSize: "7px",
      backgroundPosition: "center",
      backgroundRepeat: "no-repeat",
      imageRendering: "pixelated",
    },
    // Shared-folder badge — same bordered box, share glyph masked in a themed
    // color block (css/base.css .cb-shared-glyph::before/::after).
    shared: {
      position: "absolute",
      left: "-2px",
      bottom: "-2px",
      width: "9px",
      height: "9px",
      background: "var(--bg-window)",
      border: "1px solid rgb(var(--c-fg) / 0.7)",
      "&::after": {
        content: "''",
        position: "absolute",
        left: "0",
        bottom: "0",
        width: "7px",
        height: "7px",
        backgroundColor: "#284870",
        WebkitMask: "url(\"img/icons/hackernoon/solid/share-solid.svg\") center / contain no-repeat",
        mask: "url(\"img/icons/hackernoon/solid/share-solid.svg\") center / contain no-repeat",
      },
    },
    // Mini-window fallback (.cb-desktop-mini-window) — a tiny titled window
    // shape shown when an entry has no resolvable glyph.
    fallback: {
      width: "26px",
      height: "20px",
      border: "1px solid rgb(var(--c-accent) / 0.55)",
      background: "var(--bg-window)",
      position: "relative",
      "&::before": {
        content: "''",
        position: "absolute",
        top: "0",
        left: "0",
        right: "0",
        height: "4px",
        borderBottom: "1px solid rgb(var(--c-accent) / 0.55)",
        background:
          "repeating-linear-gradient(0deg, transparent 0px, transparent 1px, rgb(var(--c-accent) / 0.25) 1px, rgb(var(--c-accent) / 0.25) 2px)",
      },
    },
  },
});

/** Centered, wrapping name label, max 88px (.cb-desktop-name). */
export const DESKTOP_NAME_STYLE: StyleObject = {
  maxWidth: `${ICON_W}px`,
  textAlign: "center",
  lineHeight: "1.1",
  wordBreak: "break-word",
};
