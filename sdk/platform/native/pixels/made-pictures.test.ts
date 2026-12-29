import { expect, test } from "bun:test";
import type { SkiaImage } from "../../renderer/skia-api.ts";
import type { SkiaWorkerSurfaces } from "../../renderer/skia-renderer.ts";
import { createMadePictures } from "./made-pictures.ts";

const picture = (handle: number) => ({ handle }) as unknown as SkiaImage;

function surfaces() {
  const opened: string[] = [];
  const rest: SkiaWorkerSurfaces = {
    open() {
      opened.push("a worker's");
      return {
        transfer: { type: "canvas-worker-transfer", width: 1, height: 1, displayPaced: true },
        take: () => null,
        close() {},
      };
    },
  };
  const pictures = createMadePictures();
  return { opened, pictures, over: pictures.over(rest, picture) };
}

test("a claimed canvas shows the pictures it is given, and says when there is one", () => {
  const { pictures, over, opened } = surfaces();
  const frames: string[] = [];
  let next: number | null = 7;
  let surface: ReturnType<SkiaWorkerSurfaces["open"]> | null = null;
  const announce = pictures.claim(
    () => next,
    () => {
      surface = over.open(20, 10, undefined, () => frames.push("frame"));
    },
  );
  const shown = surface as unknown as ReturnType<SkiaWorkerSurfaces["open"]>;
  expect(opened).toEqual([]);
  announce();
  expect(frames).toEqual(["frame"]);
  expect(shown.take()).toEqual(picture(7));
  next = null;
  expect(shown.take()).toBeNull();
  next = 8;
  shown.close();
  announce();
  expect(shown.take()).toBeNull();
  expect(frames).toEqual(["frame"]);
});

test("any other canvas is a worker's, also after a claim that failed", () => {
  const { pictures, over, opened } = surfaces();
  over.open(1, 1, undefined, () => {});
  expect(() =>
    pictures.claim(
      () => 1,
      () => {
        throw new Error("no canvas");
      },
    ),
  ).toThrow("no canvas");
  over.open(1, 1, undefined, () => {});
  expect(opened).toHaveLength(2);
});
