import { expect, test } from "bun:test";
import { RImage } from "./image.ts";

test("Image retains source, alternative text, and fit policy", () => {
  const image = new RImage("img/clipart/cat.svg", "Cat").fit("contain");

  expect(image.snapshot().state.content).toMatchObject({
    imageSource: "img/clipart/cat.svg",
    imageAlt: "Cat",
    imageFit: "contain",
  });
});
