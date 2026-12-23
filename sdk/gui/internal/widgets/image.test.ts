import { fixturePromise } from "../../../std/testing/promise.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { Box } from "./box.ts";
import { Image } from "./image.ts";
import { recordingEnvironment, testFileHost } from "../../test-environment.ts";

test("Image retains source, alternative text, and fit policy", () => {
  const image = new Image("img/clipart/cat.svg", "Cat").fit("contain");

  expect(widgetKernel(image).snapshot().state.content).toMatchObject({
    imageSource: "img/clipart/cat.svg",
    imageAlt: "Cat",
    imageFit: "contain",
  });
});

test("Image binds fit policy without exposing a native image", () => {
  const fit = signal<"contain" | "cover" | "fill">("contain");
  const image = new Image().bindFit(fit);

  fit.set("cover");
  expect(widgetKernel(image).snapshot().state.content.imageFit).toBe("cover");
});

test("a picture that fills may be smaller than it is", () => {
  const image = new Image("photo.png").fit("scale-down").widthSizing("fill").heightSizing("fill");
  new Box().flexCol().child(image);
  const { layout, content } = widgetKernel(image).state;
  expect(layout.minWidth).toEqual({ unit: "px", value: 0 });
  expect(layout.minHeight).toEqual({ unit: "px", value: 0 });
  expect(content.imageFit).toBe("scale-down");
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("Image.file shows the URL its host's files give, once it has a host", async () => {
  const host = recordingEnvironment(320, true, {
    host: { files: testFileHost({}, { "/Home/cat.png": "blob:cat", "/Home/dog.png": "blob:dog" }) },
  });
  try {
    const image = new Image().file("/Home/dog.png").file("/Home/cat.png");
    await settle();
    expect(image.getSource()).toBeNull(); // detached: nothing to read yet
    expect(image.getFile()).toBe("/Home/cat.png");
    widgetKernel(image).mount(host.renderer, "root", host.environment);
    await settle();
    expect(image.getSource()).toBe("blob:cat");
    image.file("/Home/dog.png");
    await settle();
    expect(image.getSource()).toBe("blob:dog");
    image.file("/Home/missing.png");
    await settle();
    expect(image.getSource()).toBeNull();
  } finally {
    host.environment.dispose();
  }
});

test("Image.file shows nothing where the host has no files, or cannot read one", async () => {
  const none = recordingEnvironment(320, true, { host: {} });
  const failing = recordingEnvironment(320, true, {
    host: {
      files: {
        fileUrl: () => Promise.reject(new Error("gone")),
        listFolder: () => fixturePromise(() => []),
        folder: () => {
          throw new Error("ENOTSUP: no named folders");
        },
      },
    },
  });
  try {
    const a = new Image("img/x.svg");
    widgetKernel(a).mount(none.renderer, "a", none.environment);
    a.file("/Home/cat.png");
    const b = new Image("img/x.svg");
    widgetKernel(b).mount(failing.renderer, "b", failing.environment);
    b.file("/Home/cat.png");
    await settle();
    expect(a.getSource()).toBeNull();
    expect(b.getSource()).toBeNull();
  } finally {
    none.environment.dispose();
    failing.environment.dispose();
  }
});
