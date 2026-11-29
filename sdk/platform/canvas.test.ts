import { expect, test } from "bun:test";
import { inflateSync } from "node:zlib";
import { bindCanvasImageHost, dataUrlFromPixels, measureImage } from "./canvas.ts";
import { browserCanvasImageHost } from "./browser-canvas-image-host.ts";

test("dataUrlFromPixels constructs native ImageData from renderer-neutral pixels", () => {
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  const imageDataDescriptor = Object.getOwnPropertyDescriptor(globalThis, "ImageData");
  const pixels = new Uint8ClampedArray([255, 0, 0, 255]);
  let written: object | null = null;

  class FakeImageData {
    constructor(
      readonly data: Uint8ClampedArray,
      readonly width: number,
      readonly height: number,
    ) {}
  }

  Object.defineProperty(globalThis, "ImageData", {
    configurable: true,
    value: FakeImageData,
  });
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      createElement: () => ({
        width: 0,
        height: 0,
        getContext: () => ({
          putImageData: (value: object) => {
            written = value;
          },
        }),
        toDataURL: () => "data:image/png;base64,cursor",
      }),
    },
  });

  const release = bindCanvasImageHost(browserCanvasImageHost);
  try {
    expect(dataUrlFromPixels({ width: 1, height: 1, data: pixels })).toBe(
      "data:image/png;base64,cursor",
    );
    expect(written).toBeInstanceOf(FakeImageData);
    expect(written).toEqual({ data: pixels, width: 1, height: 1 });
  } finally {
    release();
    if (documentDescriptor) Object.defineProperty(globalThis, "document", documentDescriptor);
    else Reflect.deleteProperty(globalThis, "document");
    if (imageDataDescriptor) Object.defineProperty(globalThis, "ImageData", imageDataDescriptor);
    else Reflect.deleteProperty(globalThis, "ImageData");
  }
});

test("dataUrlFromPixels encodes a readable PNG without a document", () => {
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  Reflect.deleteProperty(globalThis, "document");
  try {
    const data = new Uint8ClampedArray([255, 0, 0, 255, 0, 128, 255, 64]);
    const url = dataUrlFromPixels({ width: 1, height: 2, data });
    expect(url.startsWith("data:image/png;base64,")).toBe(true);
    const png = Buffer.from(url.slice("data:image/png;base64,".length), "base64");
    expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    expect(png.readUInt32BE(16)).toBe(1);
    expect(png.readUInt32BE(20)).toBe(2);
    const idatLength = png.readUInt32BE(33);
    const pixels = inflateSync(png.subarray(41, 41 + idatLength));
    expect(pixels).toEqual(Buffer.from([0, ...data.subarray(0, 4), 0, ...data.subarray(4)]));
  } finally {
    if (documentDescriptor) Object.defineProperty(globalThis, "document", documentDescriptor);
    else Reflect.deleteProperty(globalThis, "document");
  }
});

test("measureImage does not treat an encoded PNG header as successful native decode", async () => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "Image");
  Reflect.deleteProperty(globalThis, "Image");
  try {
    {
      expect(
        measureImage(
          "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        ),
      ).rejects.toThrow("requires an image decoder");
      await Promise.resolve();
    }
  } finally {
    if (descriptor) Object.defineProperty(globalThis, "Image", descriptor);
  }
});
