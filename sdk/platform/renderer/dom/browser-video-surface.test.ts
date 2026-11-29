import { required as requireFixture } from "../../../std/testing/required.ts";
import { afterEach, expect, test } from "bun:test";
import type { CanvasKit } from "../../../../vendor/canvaskit/canvaskit.cjs";
import { VideoPlayer } from "../../../gui/internal/widgets/video-player.ts";
import { browserVideoSurfaces } from "./browser-video-surface.ts";

const originals = new Map<string, PropertyDescriptor | undefined>();
function replace(name: string, value: unknown) {
  originals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, value });
}
afterEach(() => {
  for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  originals.clear();
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
function fixture() {
  let source: string | null = null,
    requested = 0,
    commits = 0,
    closed = 0;
  const callbacks = new Map<number, () => void>();
  const video = Object.assign(new EventTarget(), {
    currentTime: 0,
    duration: 10,
    readyState: 2,
    videoWidth: 16,
    videoHeight: 8,
    getAttribute: () => source,
    removeAttribute: () => {
      source = null;
    },
    load() {},
    pause() {},
    play: async () => {},
    requestVideoFrameCallback(fn: () => void) {
      callbacks.set(++requested, fn);
      return requested;
    },
    cancelVideoFrameCallback(id: number) {
      callbacks.delete(id);
    },
  });
  Object.defineProperty(video, "src", {
    set(value: string) {
      source = value;
    },
  });
  const captures: Array<(bitmap: ImageBitmap) => void> = [];
  replace("document", { createElement: () => video });
  replace("localStorage", { getItem: () => null });
  replace("createImageBitmap", () => new Promise<ImageBitmap>((resolve) => captures.push(resolve)));
  const kit = {
    MakeLazyImageFromTextureSource: (_bitmap: ImageBitmap) => ({
      width: () => 16,
      height: () => 8,
      delete: () => {},
    }),
  } as unknown as CanvasKit;
  const surface = browserVideoSurfaces(kit, () => true).create(
    new VideoPlayer().id,
    () => {},
    () => commits++,
  );
  const frame = () => {
    const next = callbacks.entries().next().value;
    expect(next).toBeDefined();
    callbacks.delete(requireFixture(next, "browser-video-surface.test.ts:70: expected next")[0]);
    requireFixture(next, "browser-video-surface.test.ts:71: expected next")[1]();
  };
  const complete = () => {
    requireFixture(
      captures.shift(),
      "browser-video-surface.test.ts:75: expected captures.shift()",
    )({
      close() {
        closed++;
      },
    } as ImageBitmap);
  };
  return {
    surface,
    video,
    frame,
    complete,
    pending: () => callbacks.size,
    captures: () => captures.length,
    commits: () => commits,
    closed: () => closed,
  };
}

test.each(["seeked", "pause", "ended"])(
  "video capture parks until presentation and refreshes a hidden %s",
  async (event) => {
    const f = fixture();
    f.surface.sync({ mediaSource: "fixture:one" });
    f.frame();
    expect(f.captures()).toBe(1);
    expect(f.pending()).toBe(1);
    f.complete();
    await settle();
    expect(f.commits()).toBe(1);
    f.frame(); // one lookahead notices a newer frame, then parks without capture
    expect(f.pending()).toBe(0);
    // Hidden/minimized: a seek cannot accumulate an unbounded queue of frames.
    f.video.dispatchEvent(new Event(event));
    f.video.dispatchEvent(new Event(event));
    expect(f.captures()).toBe(0);
    f.surface.presented();
    expect(f.captures()).toBe(1);
    f.complete();
    await settle();
    expect(f.commits()).toBe(2);
    expect(f.closed()).toBe(1);
    f.surface.presented();
    expect(f.pending()).toBe(1);
    f.surface.dispose();
    expect(f.pending()).toBe(0);
    expect(f.closed()).toBe(2);
  },
);

test("a capture completed after source replacement or disposal is closed without publishing", async () => {
  const f = fixture();
  f.surface.sync({ mediaSource: "fixture:one" });
  f.frame();
  f.surface.sync({ mediaSource: "fixture:two" });
  f.complete();
  await settle();
  expect(f.commits()).toBe(0);
  expect(f.closed()).toBe(1);
  f.frame();
  f.surface.dispose();
  f.complete();
  await settle();
  expect(f.commits()).toBe(0);
  expect(f.closed()).toBe(2);
  expect(f.pending()).toBe(0);
});

test("replacing a loaded source explicitly closes the held bitmap", async () => {
  const f = fixture();
  f.surface.sync({ mediaSource: "fixture:one" });
  f.frame();
  f.complete();
  await settle();
  expect(f.closed()).toBe(0);
  f.surface.sync({ mediaSource: "fixture:two" });
  expect(f.closed()).toBe(1);
  f.surface.dispose();
  expect(f.closed()).toBe(1);
});
