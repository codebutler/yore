import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { Box } from "../../gui/internal/widgets/box.ts";
import { VideoPlayer } from "../../gui/internal/widgets/video-player.ts";
import { themePalette } from "../theme-palette.ts";
import { SkiaText } from "./skia-text.ts";
import { SkiaWidgetRenderer, type SkiaTarget } from "./skia-renderer.ts";
import { SkiaVideos, type SkiaVideoFactory, type VideoPlayerEvent } from "./skia-video.ts";
import { admitSkiaSnapshots } from "./skia-capability-admission.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

test("video admission requires a bound host, including empty sources", () => {
  const snapshots = [new VideoPlayer().snapshot()];
  expect(admitSkiaSnapshots(snapshots, "initial-snapshot").type).toBe("rejected");
  expect(admitSkiaSnapshots(snapshots, "initial-snapshot", true).type).toBe(
    "admitted-for-current-checks",
  );
});

test("video paints decoded pixels with contain, cover, fill and presentation callbacks", async () => {
  const surface = kit.MakeSurface(8, 8)!;
  const text = new SkiaText(kit, {});
  const renderer = new SkiaWidgetRenderer();
  let presented = 0,
    retired = 0,
    made = 0;
  const sources: Array<string | undefined> = [];
  const videoMedia: SkiaVideoFactory = (id, emit) => {
    made++;
    // A wide red/blue frame: distinguish contain's letterbox from cover's crop.
    const image = kit.MakeImage(
      {
        width: 4,
        height: 2,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      },
      new Uint8Array(
        Array.from({ length: 8 }, (_, i) =>
          i % 4 < 2 ? [255, 0, 0, 255] : [0, 0, 255, 255],
        ).flat(),
      ),
      16,
    )!;
    return {
      sync: (c) => {
        sources.push(c.mediaSource);
      },
      command(action) {
        if (action.type === "play") {
          emit({ type: "media-playing", id, playing: true });
          emit({ type: "media-play-result", id, requestId: action.requestId, error: null });
        }
        if (action.type === "pause") emit({ type: "media-playing", id, playing: false });
        if (action.type === "seek")
          emit({ type: "media-time", id, currentTime: action.seconds, duration: 10 });
      },
      image: () => image,
      presented: () => {
        presented++;
      },
      dispose() {
        retired++;
        image.delete();
      },
    };
  };
  const target: SkiaTarget = {
    kit,
    surface,
    text,
    scale: 1,
    palette: themePalette("light"),
    videoMedia,
    environment: {
      metrics: {
        viewportWidth: 8,
        viewportHeight: 8,
        containingWidth: 8,
        containingHeight: 8,
        fontSize: 14,
        characterWidth: 7,
        safeArea: { left: 0, right: 0, top: 0, bottom: 0 },
      },
      typography: { family: "ui", size: 14 },
    },
  };
  const player = new VideoPlayer().source("fixture:frame").w(8).h(8);
  const root = new Box().w(8).h(8).child(player);
  const mounted = root.mount(renderer, target);
  const pixel = (x: number, y: number) => {
    mounted.flush();
    renderer.draw(renderer.tree(root.id));
    const frame = surface.makeImageSnapshot();
    try {
      return Array.from(
        frame.readPixels(x, y, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        })!,
      );
    } finally {
      frame.delete();
    }
  };
  try {
    expect(pixel(0, 3)).toEqual([255, 0, 0, 255]);
    expect(pixel(7, 3)).toEqual([0, 0, 255, 255]);
    expect(pixel(0, 0)).not.toEqual([255, 0, 0, 255]);
    player.fit("cover");
    expect(pixel(0, 0)).toEqual([255, 0, 0, 255]);
    player.fit("fill");
    expect(pixel(7, 7)).toEqual([0, 0, 255, 255]);
    expect(presented).toBeGreaterThan(0);
    await player.play();
    expect(player.isPlaying()).toBe(true);
    player.seek(4);
    expect(player.currentTime()).toBe(4);
    player.pause();
    expect(player.isPlaying()).toBe(false);
    player.source("fixture:replacement");
    mounted.flush();
    expect(sources.at(-1)).toBe("fixture:replacement");
    expect(made).toBe(1);
    root.remove(player);
    mounted.flush();
    const previous = presented;
    renderer.draw(renderer.tree(root.id));
    expect(presented).toBe(previous);
  } finally {
    mounted.dispose();
    await Promise.resolve();
    text.dispose();
    surface.dispose();
  }
  expect(retired).toBe(1);
});

test("fullscreen adoption preserves one decoder and routes late events to the current owner", async () => {
  const videos = new SkiaVideos(),
    id = new VideoPlayer().id;
  const firstEvents: VideoPlayerEvent[] = [],
    secondEvents: VideoPlayerEvent[] = [];
  const first = { events: (event: VideoPlayerEvent) => firstEvents.push(event), invalidate() {} };
  const second = { events: (event: VideoPlayerEvent) => secondEvents.push(event), invalidate() {} };
  let made = 0,
    disposed = 0,
    emit!: (event: VideoPlayerEvent) => void;
  const create: SkiaVideoFactory = (_id, send) => {
    made++;
    emit = send;
    return {
      sync() {},
      command() {},
      image: () => null,
      presented() {},
      dispose() {
        disposed++;
      },
    };
  };
  videos.sync(first, id, { mediaType: "video" }, create);
  const original = videos.get(first, id);
  videos.release(first, new Set());
  videos.sync(second, id, { mediaType: "video" }, create);
  await Promise.resolve();
  emit({ type: "media-time", id, currentTime: 5, duration: 10 });
  expect(firstEvents).toEqual([]);
  expect(secondEvents).toHaveLength(1);
  expect(videos.get(second, id)).toBe(original);
  expect(made).toBe(1);
  expect(disposed).toBe(0);
  videos.release(first, new Set()); // stale old-root teardown cannot kill the new owner
  await Promise.resolve();
  expect(disposed).toBe(0);
  videos.release(second, new Set());
  await Promise.resolve();
  expect(disposed).toBe(1);
  emit({ type: "media-loaded", id });
  expect(secondEvents).toHaveLength(1);
});
