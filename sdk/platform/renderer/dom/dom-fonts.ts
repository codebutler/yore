import { CORE_FONT_FACES, coreFontStackNames, MONO_FONT_STACK } from "../../font-assets.ts";
import type { TypographyState } from "../types.ts";

/** Native font spelling shared by style lowering and readiness requests. */
export function domFontFamily(
  family: TypographyState["family"],
  ui = `var(--font-ui, ${coreFontStackNames("ui")},sans-serif)`,
): string | undefined {
  switch (family) {
    case "ui":
      return ui;
    // One monospace face: "code" is the programming-text spelling of it.
    case "mono":
    case "code":
      return MONO_FONT_STACK;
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
