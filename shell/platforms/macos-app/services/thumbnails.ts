// Pictures of files' contents in place of their glyphs, drawn by the bundle's
// native library in a worker the workers binding starts. Given to an app
// whose code shows files' icons.

import { bindSeam } from "../../seams.ts";
import { createNativeThumbnails } from "../../../../sdk/platform/native/thumbnails.ts";
import { bindThumbnailEngine } from "../../../../sdk/platform/thumbnails.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindThumbnails: SingleAppBinding = ({ ffiLibrary }) => {
  if (!ffiLibrary) throw new Error("Thumbnails are drawn by the native library, given to none");
  const thumbnails = createNativeThumbnails(ffiLibrary);
  const unbind = bindSeam("bindThumbnailEngine", () => bindThumbnailEngine(thumbnails.engine));
  return async () => {
    unbind();
    await thumbnails.dispose();
  };
};
export default bindThumbnails;
