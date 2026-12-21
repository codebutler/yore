// Keep the renderer's existing import path for its named icon assets.
export { ICON_ASSETS, LUMINANCE_ICONS, iconAsset, lagoonIconAsset } from "../icon-assets.ts";

// The modem LED and the sharing hand's cuff take the live status colour.
export function lagoonTintMask(name: string): string | undefined {
  const key = name.startsWith("px-") ? name.slice(3) : name;
  return key === "modem" || key === "share" ? `img/icons/yore/lagoon-${key}-tint.svg` : undefined;
}
