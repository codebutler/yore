import {
  CODE_FONT_STACK,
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
  // Both chosen faces can change while text is shown.
  if (family === "mono" || family === "code") {
    const prefix = family === "code" ? "code" : "mono";
    return [
      ["--yore-faux-bold", `var(--${prefix}-faux-bold, 0)`],
      ["--yore-font-synthesis", `var(--${prefix}-font-synthesis, auto)`],
    ];
  }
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

// Yoremoji's pixel emoji, second after each text face (see CORE_FONT_FACES.emoji).
const emoji = `'${CORE_FONT_FACES.emoji.family}'`;

/** Native font spelling shared by style lowering and readiness requests. */
export function domFontFamily(
  family: TypographyState["family"],
  ui = `var(--font-ui, ${coreFontStackNames("ui")},sans-serif)`,
): string | undefined {
  switch (family) {
    case "ui":
      return ui;
    case "mono":
      return `var(--font-mono, ${MONO_FONT_STACK})`;
    case "code":
      return `var(--font-code, ${CODE_FONT_STACK})`;
    case "classic-mono":
      return "'Courier','Courier New',monospace";
    case "serif":
      return `'Instrument Serif',${emoji},serif`;
    case "display":
      return `${coreFontStackNames("display")},monospace`;
    case "heading":
      return `'Chakra Petch',${emoji},sans-serif`;
    case "technical":
      return `${coreFontStackNames("technical")},monospace`;
    case "chat":
      return `'Cairo',${emoji},'${CORE_FONT_FACES.krypton.family}',sans-serif`;
    case "prose":
      return `'Cairo',${emoji},sans-serif`;
    case "handwriting":
      return `'Comic Neue',${emoji},'Comic Sans MS',cursive`;
    case undefined:
      return undefined;
  }
}
