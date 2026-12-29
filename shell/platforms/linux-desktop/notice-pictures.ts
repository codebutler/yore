// The pictures of a notification: the icon of whoever sent it, and the picture
// it came with (a face, a cover, a screenshot), which a program sends as
// pixels or names by its file or by an icon theme's name.
import { fileURLToPath } from "node:url";
import type { DBusValue } from "../../../sdk/platform/native/linux/dbus/wire.ts";
import {
  list,
  number,
  text,
  type Properties,
} from "../../../sdk/platform/native/linux/dbus/objects.ts";
import type { CanvasPixels } from "../../../sdk/gui/toolkit.ts";
import type { GlyphSpec } from "../../../sdk/system/icons.ts";
import { pictureOf } from "./pictures.ts";
import type { StatusPicture } from "./status-items.ts";

/** How many pixels across they are made, for a screen of twice the density. */
export const NOTICE_ICON = 32;
export const NOTICE_PICTURE = 96;

export interface NoticePictures {
  /** The icon of the program with this desktop entry, where it is known. */
  ofProgram(entry: string): GlyphSpec | null;
  /** The picture `name` says, a file's path or an icon's name, for `program`. */
  named(program: string, name: string, size: number): Promise<StatusPicture | null>;
}

/** An `image-data` hint, `(iiibiiay)`, no more than `most` pixels across. */
export function sentPicture(value: DBusValue | undefined, most: number): CanvasPixels | null {
  const [w, h, stride, , bits, channels, data] = list(value);
  const each = number(channels);
  if (!(data instanceof Uint8Array) || number(bits) !== 8 || (each !== 3 && each !== 4))
    return null;
  const [width, height, row] = [number(w), number(h), number(stride)];
  const alpha = each === 4 ? { alpha: 3 } : {};
  return pictureOf({ width, height, data, row, each, red: 0, green: 1, blue: 2, ...alpha }, most);
}

/** `picture` in the middle of a square, with nothing around it. */
export function squared(picture: CanvasPixels): CanvasPixels {
  const { width, height, data } = picture;
  const side = Math.max(width, height);
  if (width === height) return picture;
  const out = new Uint8ClampedArray(side * side * 4);
  const left = (side - width) >> 1;
  const top = (side - height) >> 1;
  for (let y = 0; y < height; y++)
    out.set(data.subarray(y * width * 4, (y + 1) * width * 4), ((y + top) * side + left) * 4);
  return { width: side, height: side, data: out };
}

/** What a program names: an icon, or a file by its path or its address. */
export function namedPicture(name: string): string {
  if (!name.startsWith("file:")) return name;
  try {
    return fileURLToPath(name);
  } catch {
    // On another computer, or no address at all.
    return "";
  }
}

/** The icon and the picture of one notification. Either may come later, or
 *  turn out not to be there. */
export function noticePictures(
  about: Properties,
  sent: { readonly program: string; readonly entry: string; readonly icon: string },
  pictures: NoticePictures,
): {
  readonly icon: GlyphSpec | null;
  readonly laterIcon: Promise<StatusPicture | null>;
  readonly picture: Promise<StatusPicture | null>;
} {
  const none = Promise.resolve(null);
  const read = (name: string, size: number) =>
    name
      ? pictures.named(sent.program, name, size).catch((error: unknown) => {
          console.warn("[notifications] a picture was not read:", String(error));
          return null;
        })
      : none;
  const icon = sent.entry ? pictures.ofProgram(sent.entry) : null;
  const given = namedPicture(sent.icon);
  // The order of the specification, its older names after the newer.
  const pixels =
    sentPicture(about["image-data"] ?? about["image_data"], NOTICE_PICTURE) ?? undefined;
  const file = namedPicture(text(about["image-path"]) || text(about["image_path"]));
  // Where the sender is known already, a file for its icon is a picture of
  // something else: who wrote, say.
  const other = icon && given.startsWith("/") ? given : "";
  const old = pixels || file || other ? null : sentPicture(about["icon_data"], NOTICE_PICTURE);
  const drawn = pixels ?? old;
  return {
    icon,
    laterIcon: icon ? none : read(given, NOTICE_ICON),
    picture: drawn ? Promise.resolve({ pixels: drawn }) : read(file || other, NOTICE_PICTURE),
  };
}
