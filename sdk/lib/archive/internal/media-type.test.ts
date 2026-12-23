import { expect, test } from "bun:test";
import { passiveMediaType } from "./media-type.ts";

test("pictures, sounds and videos have their type, in any case", () => {
  expect(passiveMediaType("dot.png")).toBe("image/png");
  expect(passiveMediaType("PHOTO.JPG")).toBe("image/jpeg");
  expect(passiveMediaType("song.mp3")).toBe("audio/mpeg");
  expect(passiveMediaType("clip.mov")).toBe("video/quicktime");
});

test("nothing that can carry a script has a type", () => {
  for (const name of [
    "x.svg",
    "X.SVG",
    "x.png.svg",
    "x.svgz",
    "x.html",
    "x.htm",
    "x.xhtml",
    "x.xml",
    "x.pdf",
    "x.js",
    "x.svg ",
    "png",
    "x.",
    "",
  ])
    expect(passiveMediaType(name)).toBeNull();
});
