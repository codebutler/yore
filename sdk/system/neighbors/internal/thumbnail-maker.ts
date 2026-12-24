// The desktop's own thumbnail engine, drawing for its neighbors: what
// host-thumbnails.ts answers with where a desktop runs. A background service
// (shell/background-services.ts), so a process that serves files without a
// desktop loads no engine.

import { encodePixels, hasPixelEncoder } from "../../../platform/pixel-encoding.ts";
import { hasThumbnailEngine } from "../../../platform/thumbnails.ts";
import { thumbnailForNeighbor } from "../../icons/internal/thumbnails.ts";
import { useThumbnailMaker, type ThumbnailMaker } from "./host-thumbnails.ts";
import { sentPicture } from "./sent-picture.ts";

const makeThumbnail: ThumbnailMaker = async (file, px) => {
  const drawn = await thumbnailForNeighbor(file, px);
  return drawn && sentPicture(drawn, encodePixels);
};

let release: (() => void) | null = null;

export function start(): Promise<void> {
  release ??= useThumbnailMaker(() =>
    hasThumbnailEngine() && hasPixelEncoder() ? makeThumbnail : "none",
  );
  return Promise.resolve();
}

export function stop(): void {
  release?.();
  release = null;
}
