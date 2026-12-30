// The desktop's own look as custom properties for the site's stylesheet: the
// blue theme's colours (sdk/platform/theme-palette.ts) and the pixel icons
// (sdk/platform/icon-assets.ts), so neither is copied by hand.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ICON_ASSETS } from "../../sdk/platform/icon-assets.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";

/** The icons `site.css` draws, by their names in the desktop. */
const ICONS = [
  "arrow-left",
  "arrow-right",
  "book",
  "chevron-down",
  "chevron-right",
  "external-link",
  "file-text",
  "github",
  "home",
  "moon",
  "notebook",
  "rss-square",
  "search",
] as const satisfies readonly (keyof typeof ICON_ASSETS)[];

const COLORS = [
  "accent",
  "foreground",
  "window",
  "button",
  "input",
  "desktop",
  "scrollTrack",
] as const;

export function themeCss(repoRoot: string): string {
  const light = themePalette("light");
  const dark = themePalette("dark");
  const colors = COLORS.map(
    (name) =>
      `--${name}: light-dark(rgb(${light[name].rgb.join(" ")}), rgb(${dark[name].rgb.join(" ")}));`,
  );
  const files = [
    ...ICONS.map((name) => [name, ICON_ASSETS[name]] as const),
    ["yore", "img/icons/yore/computer-favicon.svg"] as const,
  ];
  const icons = files.map(([name, file]) => {
    const svg = readFileSync(join(repoRoot, file), "utf8").trim();
    return `--i-${name}: url("data:image/svg+xml,${encodeURIComponent(svg)}");`;
  });
  return `:root {\n  ${[...colors, ...icons].join("\n  ")}\n}\n`;
}
