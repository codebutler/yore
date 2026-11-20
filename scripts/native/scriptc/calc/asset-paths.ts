import { readdirSync } from "node:fs";
import { join } from "node:path";
import { coreFontFilePaths } from "../../../../sdk/platform/font-assets.ts";

// The frame, palette, and widgets resolve their icon names through this catalog.
export function calcAssetPaths(root: string): string[] {
  const directory = "img/icons/pixelarticons";
  return [
    ...coreFontFilePaths(),
    ...readdirSync(join(root, directory))
      .filter((name) => name.endsWith(".svg"))
      .sort()
      .map((name) => directory + "/" + name),
  ];
}
