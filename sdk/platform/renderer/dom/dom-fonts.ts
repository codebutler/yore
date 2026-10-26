import {
  CORE_FONT_FACES,
  coreFontStackNames,
  fauxBold,
  MONO_FONT_STACK,
} from "../../font-assets.ts";
import type { TypographyState } from "../types.ts";

/** The custom properties a font role hands down to faux bold (the
 *  retained sheet's `[data-yore-bold]` rule): whether the face has a bold
 *  cut, and so whether the browser may synthesize one. None for no role
 *  (inherited). */
export function fauxBoldFaceCss(family: TypographyState["family"]): [string, string][] {
  if (family === undefined) return [];
  // The system monospace face can change while text is shown, and only a
  // pixel face lacks a bold cut: read it from the theme (theme-colors.css).
  if (family === "mono" || family === "code")
    return [
      ["--yore-faux-bold", "var(--mono-faux-bold, 0)"],
      ["--yore-font-synthesis", "var(--mono-font-synthesis, auto)"],
    ];
  const faux = fauxBold(family);
  return [
    ["--yore-faux-bold", faux ? "1" : "0"],
    ["--yore-font-synthesis", faux ? "none" : "auto"],
  ];
}

/** Apply `fauxBoldFaceCss` to an element's inline style (cleared for no role). */
export function setFauxBoldFace(
  style: CSSStyleDeclaration,
  family: TypographyState["family"],
): void {
  const props = fauxBoldFaceCss(family);
  if (!props.length) {
    style.removeProperty("--yore-faux-bold");
    style.removeProperty("--yore-font-synthesis");
  }
  for (const [name, value] of props) style.setProperty(name, value);
}

/** Native font spelling shared by style lowering and readiness requests. */
export function domFontFamily(
  family: TypographyState["family"],
  ui = `var(--font-ui, ${coreFontStackNames("ui")},sans-serif)`,
): string | undefined {
  switch (family) {
    case "ui":
      return ui;
    // One monospace face: "code" is the programming-text spelling of it.
    // Through the variable, so text already styled follows a face change.
    case "mono":
    case "code":
      return `var(--font-mono, ${MONO_FONT_STACK})`;
    case "classic-mono":
      return "'Courier','Courier New',monospace";
    case "serif":
      return "'Instrument Serif',serif";
    case "display":
      return `${coreFontStackNames("display")},monospace`;
    case "workbench":
      return "'Workbench',monospace";
    case "technical":
      return `${coreFontStackNames("technical")},monospace`;
    case "chat":
      return `'Cairo','${CORE_FONT_FACES.krypton.family}',sans-serif`;
    case "prose":
      return "'Cairo',sans-serif";
    case "handwriting":
      return "'Comic Neue','Comic Sans MS',cursive";
    case undefined:
      return undefined;
  }
}
