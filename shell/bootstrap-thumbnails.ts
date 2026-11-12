import { bindThumbnailEngine } from "../sdk/platform/thumbnails.ts";
import { browserThumbnails } from "../sdk/platform/browser-thumbnails.ts";

// The browser host's thumbnail engine. Binding it loads nothing: its worker
// starts with the first thumbnail a file view asks for.
export const releaseThumbnailEngine = bindThumbnailEngine(browserThumbnails);
