import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { Image } from "./image.ts";

test("Image retains source, alternative text, and fit policy", () => {
  const image = new Image("img/clipart/cat.svg", "Cat").fit("contain");

  expect(image.snapshot().state.content).toMatchObject({
    imageSource: "img/clipart/cat.svg",
    imageAlt: "Cat",
    imageFit: "contain",
  });
});

test("Image binds fit policy without exposing a native image", () => {
  const fit = signal<"contain" | "cover" | "fill">("contain");
  const image = new Image().bindFit(fit);

  fit.set("cover");
  expect(image.snapshot().state.content.imageFit).toBe("cover");
});
