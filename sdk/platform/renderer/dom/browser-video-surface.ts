// Decoding stays in Chromium's media pipeline. createImageBitmap snapshots a
// decoded frame asynchronously; CanvasKit imports its texture lazily, without
// a JS pixel readback. One capture/image is in flight until presentation.
import type { CanvasKit } from "../../../../vendor/canvaskit/canvaskit.cjs";
import type { SkiaImage } from "../skia-api.ts";
import type { SkiaVideoFactory, SkiaVideoProvider } from "../skia-video.ts";
import { MediaElementPlayer } from "./media-element-player.ts";

export function browserVideoSurfaces(kit: CanvasKit, gpu: () => boolean): SkiaVideoProvider {
  const create: SkiaVideoFactory = (id, emit, commit) => {
    if (!gpu()) throw new Error("Browser Skia video requires GPU texture import");
    const video = document.createElement("video");
    if (
      typeof video.requestVideoFrameCallback !== "function" ||
      typeof createImageBitmap !== "function"
    )
      throw new Error("Browser Skia video requires video frame callbacks and ImageBitmap capture");
    video.playsInline = true;
    video.preload = "metadata";
    const player = new MediaElementPlayer(video);
    player.bind(id, emit);
    let image: SkiaImage | null = null;
    let heldBitmap: ImageBitmap | null = null;
    const dropFrame = () => {
      image?.delete();
      image = null;
      // The pinned CanvasKit only closes VideoFrame texture sources, despite
      // its declaration comment. ImageBitmap ownership stays with this surface.
      heldBitmap?.close();
      heldBitmap = null;
    };
    let source: string | undefined;
    let generation = 0;
    let disposed = false;
    let callback: number | null = null;
    let busy = false;
    let owed = false;
    let dirty = false;
    let failure: string | null = null;
    const debug = localStorage.getItem("yore.media.frameDebug") === "1";
    let frames = 0,
      captureMs = 0,
      importMs = 0,
      maxCaptureMs = 0,
      maxImportMs = 0;
    const report = () => {
      if (debug)
        console.info(
          "[media-frame]",
          JSON.stringify({
            id,
            frames,
            captureMs,
            importMs,
            maxCaptureMs,
            maxImportMs,
          }),
        );
    };
    const cancel = () => {
      if (callback !== null) video.cancelVideoFrameCallback(callback);
      callback = null;
    };
    const arm = () => {
      if (disposed || failure || callback !== null || !source) return;
      callback = video.requestVideoFrameCallback(() => {
        callback = null;
        capture();
      });
    };
    const capture = () => {
      if (disposed || failure || !source || video.readyState < 2) return;
      if (busy || owed) {
        dirty = true;
        return;
      }
      cancel();
      dirty = false;
      busy = true;
      const revision = generation;
      const start = performance.now();
      const pending = createImageBitmap(video);
      const elapsed = performance.now() - start;
      captureMs += elapsed;
      maxCaptureMs = Math.max(maxCaptureMs, elapsed);
      void pending
        .then((bitmap) => {
          if (disposed || revision !== generation) {
            bitmap.close();
            return;
          }
          const begin = performance.now();
          // Keep this bitmap alive until the lazy texture has been drawn and
          // its image is replaced, or until this source/player is retired.
          let next: SkiaImage;
          try {
            next = kit.MakeLazyImageFromTextureSource(bitmap);
          } catch (error) {
            bitmap.close();
            throw error;
          }
          dropFrame();
          image = next;
          heldBitmap = bitmap;
          const cost = performance.now() - begin;
          importMs += cost;
          maxImportMs = Math.max(maxImportMs, cost);
          frames++;
          owed = true;
          if (debug && frames % 60 === 0) report();
          commit();
        })
        .catch((error: unknown) => {
          if (!disposed && revision === generation) {
            failure = error instanceof Error ? error.message : String(error);
            player.command({ type: "pause" });
            console.error("[media-frame] capture failed", error);
          }
        })
        .finally(() => {
          busy = false;
          if (!disposed && !owed) {
            if (dirty) capture();
            else arm();
          }
        });
      // One lookahead callback avoids dropping every other frame at 60 fps.
      // If presentation is withheld it only marks dirty, then parks; it never
      // captures another bitmap until the display acknowledges this one.
      arm();
    };
    // A paused seek, metadata load or source replacement must publish a frame
    // even without a running video frame callback. Pause/end while hidden also
    // owe the latest frame on restore, not the older unpresented snapshot.
    const refreshEvents = ["loadeddata", "seeked", "pause", "ended"];
    for (const event of refreshEvents) video.addEventListener(event, capture);
    return {
      sync(content) {
        if (source !== content.mediaSource) {
          source = content.mediaSource;
          failure = null;
          generation++;
          cancel();
          dropFrame();
          owed = false;
          dirty = false;
        }
        player.sync({ ...content, mediaSource: content.mediaSource });
        if (!busy && !owed) arm();
      },
      command(action) {
        if (action.type === "play" && failure)
          emit({ type: "media-play-result", id, requestId: action.requestId, error: failure });
        else player.command(action);
      },
      image: () => image,
      presented() {
        if (!owed || disposed) return;
        owed = false;
        if (dirty) capture();
        else arm();
      },
      dispose() {
        disposed = true;
        generation++;
        cancel();
        for (const event of refreshEvents) video.removeEventListener(event, capture);
        player.dispose();
        dropFrame();
        report();
      },
    };
  };
  return {
    available: () =>
      gpu() &&
      typeof createImageBitmap === "function" &&
      typeof HTMLVideoElement !== "undefined" &&
      typeof HTMLVideoElement.prototype.requestVideoFrameCallback === "function",
    create,
  };
}
