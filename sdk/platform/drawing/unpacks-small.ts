// Whether a picture is small enough to unpack for a file's icon.

import { MAX_OWN_PICTURE_PIXELS, MAX_PICTURE_PIXELS } from "../renderer/picture-limit.ts";
import { imageSize, type ImageSize } from "./image-size.ts";
import { decodedSize } from "./picture-structure.ts";

/** Whether a picture may be unpacked: one of the user's own unless its header
 *  says it is enormous, any other only when it is known to be small enough. */
export async function unpacksSmall(bytes: Blob, untrusted: boolean): Promise<boolean> {
  const pixels = ({ width, height }: ImageSize) => width * height;
  if (untrusted) {
    const size = decodedSize(new Uint8Array(await bytes.arrayBuffer()));
    return !!size && pixels(size) <= MAX_PICTURE_PIXELS;
  }
  try {
    // A photo's own preview and colour profile come before its size.
    const size = imageSize(new Uint8Array(await bytes.slice(0, 1024 * 1024).arrayBuffer()));
    return !size || pixels(size) <= MAX_OWN_PICTURE_PIXELS;
  } catch {
    return true; // cut off: the decoder says what it makes of it
  }
}
