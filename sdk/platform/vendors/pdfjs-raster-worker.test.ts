import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { transform } from "../../../vendor/sucrase/sucrase.mjs";
import { required } from "../../std/testing/required.ts";

const source = readFileSync(new URL("./pdfjs-raster-worker.ts", import.meta.url), "utf8")
  .replace('import { installPdfjsShims } from "./pdfjs-shims.ts";', "")
  .replaceAll("import.meta.url", "moduleUrl");
const { code } = transform(source, { transforms: ["typescript"], disableESTransforms: true });

function bootstrap(
  module: object,
  post: (message: unknown) => void,
  queue: (callback: () => void) => void = queueMicrotask,
) {
  const scope: {
    fonts: object;
    onmessage: ((event: MessageEvent<unknown>) => void) | null;
    postMessage(message: unknown): void;
  } = {
    fonts: {},
    onmessage: null,
    postMessage(message) {
      expect(this).toBe(scope);
      post(message);
    },
  };
  class Canvas {
    getContext() {
      return {
        fillStyle: "",
        fillRect() {},
        getImageData: () => ({ data: new Uint8ClampedArray(4) }),
      };
    }
  }
  // oxlint-disable-next-line typescript/no-implied-eval -- Run this worker with only its module, canvas and event ports supplied by the fixture.
  const run = new Function(
    "self",
    "loadModule",
    "installPdfjsShims",
    "OffscreenCanvas",
    "queueMicrotask",
    "moduleUrl",
    code.replace(/\bimport\(/g, "loadModule("),
  );
  Reflect.apply(run, undefined, [
    scope,
    () => Promise.resolve(module),
    () => {},
    Canvas,
    queue,
    "https://worker.test/sdk/platform/vendors/pdfjs-raster-worker.ts",
  ]);
  return (data: unknown) => {
    required(scope.onmessage, "worker installs its handler")(new MessageEvent("message", { data }));
  };
}

test("raster messages run concurrently and retain bare getDocument and scope receivers", async () => {
  const gate = Promise.withResolvers<undefined>();
  const rendering = Promise.withResolvers<undefined>();
  const delivered = Promise.withResolvers<undefined>();
  const messages: unknown[] = [];
  let opens = 0;
  let renders = 0;
  const bytes = new Uint8Array([1]);
  const module = {
    GlobalWorkerOptions: { workerSrc: "" },
    getDocument(this: void, options: { data: unknown }) {
      expect(this).toBeUndefined();
      expect(options.data).toBe(bytes);
      opens++;
      return {
        promise: Promise.resolve({
          getPage: () =>
            Promise.resolve({
              getViewport: () => ({ width: 1, height: 1 }),
              render() {
                if (++renders === 2) rendering.resolve(undefined);
                return { promise: gate.promise };
              },
              cleanup() {},
            }),
          destroy: () => Promise.resolve(),
        }),
      };
    },
  };
  const dispatch = bootstrap(module, (message) => {
    messages.push(message);
    if (messages.length === 2) delivered.resolve(undefined);
  });
  dispatch({ id: 1, type: "render", doc: 1, bytes, page: 0, scale: 1 });
  dispatch({ id: 2, type: "render", doc: 1, page: 1, scale: 1 });
  await rendering.promise;
  expect(opens).toBe(1);
  expect(messages).toHaveLength(0);
  gate.resolve(undefined);
  await delivered.promise;
  expect(messages).toHaveLength(2);
});

test("a failed error response reaches the worker error channel with its original identity", async () => {
  const failure = new Error("original post failure");
  const queued = Promise.withResolvers<() => void>();
  const dispatch = bootstrap(
    {},
    () => {
      throw failure;
    },
    (callback) => {
      queued.resolve(callback);
    },
  );
  dispatch({ id: 3, type: "render", doc: 1, page: 0, scale: 1 });
  const report = await queued.promise;
  let received: unknown;
  try {
    report();
  } catch (error) {
    received = error;
  }
  expect(received).toBe(failure);
});
