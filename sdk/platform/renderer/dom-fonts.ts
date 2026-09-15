import { coreFontStackNames } from "../font-assets.ts";
import type { TypographyState } from "./types.ts";

/** Native font spelling shared by style lowering and readiness requests. */
export function domFontFamily(
  family: TypographyState["family"],
  ui = `var(--font-ui, ${coreFontStackNames("ui")},sans-serif)`,
): string | undefined {
  switch (family) {
    case "ui":
      return ui;
    case "mono":
      return `${coreFontStackNames("mono")},monospace`;
    case "system-mono":
      return "monospace";
    case "code":
      return "'Geist Mono','VT323',monospace";
    case "classic-mono":
      return "'Courier','Courier New',monospace";
    case "serif":
      return "'Instrument Serif',serif";
    case "display":
      return `${coreFontStackNames("display")},monospace`;
    case "workbench":
      return "'Workbench',monospace";
    case "technical":
      return "'Share Tech Mono','VT323',monospace";
    case "chat":
      return "'Cairo','Geist Mono',sans-serif";
    case "handwriting":
      return "'Comic Neue','Comic Sans MS',cursive";
    case undefined:
      return undefined;
  }
}
