import type { ImageSample } from "../../sdk/platform/blob.ts";
import type { DesktopPictureFit } from "../../sdk/system/appearance/internal/desktop-picture.ts";

type Size = { readonly width: number; readonly height: number };
type Rect = Size & { readonly left: number; readonly top: number };
type Rgb = readonly [number, number, number];

const LIGHT_INK: Rgb = [245, 248, 255];

function linear(value: number): number {
  const channel = value / 255;
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function luminance(rgb: Rgb): number {
  return 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
}

/** Choose the ink with the stronger average contrast over an icon's artwork and name. */
export function lightInkForPicture(
  image: ImageSample,
  fit: DesktopPictureFit,
  viewport: Size,
  tile: Rect,
  background: Rgb,
  darkInk: Rgb,
): boolean {
  if (!image.width || !image.height || !viewport.width || !viewport.height)
    return luminance(background) < 0.28;
  const scale =
    fit === "stretch"
      ? 1
      : fit === "fit"
        ? Math.min(viewport.width / image.width, viewport.height / image.height)
        : Math.max(viewport.width / image.width, viewport.height / image.height);
  const drawnWidth = fit === "stretch" ? viewport.width : image.width * scale;
  const drawnHeight = fit === "stretch" ? viewport.height : image.height * scale;
  const offsetX = (viewport.width - drawnWidth) / 2;
  const offsetY = (viewport.height - drawnHeight) / 2;
  let brightness = 0;
  for (const fy of [0.2, 0.5, 0.8])
    for (const fx of [0.2, 0.5, 0.8]) {
      const x = tile.left + tile.width * fx;
      const y = tile.top + tile.height * fy;
      const sourceX =
        fit === "stretch" ? (x / viewport.width) * image.width : (x - offsetX) / scale;
      const sourceY =
        fit === "stretch" ? (y / viewport.height) * image.height : (y - offsetY) / scale;
      if (sourceX < 0 || sourceY < 0 || sourceX >= image.width || sourceY >= image.height) {
        brightness += luminance(background);
        continue;
      }
      const index = (Math.floor(sourceY) * image.width + Math.floor(sourceX)) * 4;
      const alphaByte = image.data[index + 3];
      const red = image.data[index];
      const green = image.data[index + 1];
      const blue = image.data[index + 2];
      const [backgroundRed, backgroundGreen, backgroundBlue] = background;
      if (
        alphaByte === undefined ||
        red === undefined ||
        green === undefined ||
        blue === undefined ||
        backgroundRed === undefined ||
        backgroundGreen === undefined ||
        backgroundBlue === undefined
      )
        throw new RangeError(`Desktop wallpaper pixel ${index} is incomplete`);
      const alpha = alphaByte / 255;
      brightness += luminance([
        red * alpha + backgroundRed * (1 - alpha),
        green * alpha + backgroundGreen * (1 - alpha),
        blue * alpha + backgroundBlue * (1 - alpha),
      ]);
    }
  const backgroundLuminance = brightness / 9;
  const lightContrast = (luminance(LIGHT_INK) + 0.05) / (backgroundLuminance + 0.05);
  const darkContrast = (backgroundLuminance + 0.05) / (luminance(darkInk) + 0.05);
  return lightContrast > darkContrast;
}
