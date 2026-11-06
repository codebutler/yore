import { expect, test } from "bun:test";
import { bindModuleWorkerFactory, hasModuleWorkerFactory } from "../make-worker.ts";
import { SkiaTextRasterThread } from "./skia-text-raster-thread.ts";
import { prepareRichClipboardPayload } from "./rich-clipboard-payload.ts";
import { attachLayoutThread, endLayoutThreads } from "./skia-layout-thread.ts";
import { Box } from "../../gui/box.ts";

const factory = (url: string | URL) => new Worker(url, { type: "module" });

test("host retirement rejects outstanding raster work before exit and permits rebind after exit", async () => {
  const release = bindModuleWorkerFactory(factory);
  const raster = new SkiaTextRasterThread({ faces: {}, stacks: {} });
  const request = raster.measure({
    text: "pending",
    style: { size: 14 },
    styled: null,
    wrap: null,
  });
  const rejected = request.catch((error: unknown) => error);
  const closing = release();
  expect(release()).toBe(closing);
  expect(() => bindModuleWorkerFactory(factory)).toThrow("already bound");
  expect(await rejected).toEqual(new Error("Text raster worker stopped"));
  await closing;
  expect(hasModuleWorkerFactory()).toBe(false);
  raster.dispose();
  const next = bindModuleWorkerFactory(factory);
  await next();
});

test("host retirement fails a pending layout once and drains its real worker", async () => {
  const release = bindModuleWorkerFactory(factory);
  const box = new Box();
  const failures: string[] = [];
  const channel = attachLayoutThread(
    box.id,
    {
      id: box.id,
      kind: "box",
      state: box.state,
      children: [],
    },
    { faces: {}, stacks: {} },
    0,
    {
      delta() {},
      failed(reason) {
        failures.push(reason);
      },
    },
  );
  await release();
  expect(failures).toEqual(["layout worker stopped"]);
  channel.dispose();
  endLayoutThreads();
  const next = bindModuleWorkerFactory(factory);
  await next();
});

test("host retirement settles an outstanding clipboard serialization", async () => {
  const release = bindModuleWorkerFactory(factory);
  const request = prepareRichClipboardPayload(
    {
      nodeType: 11,
      namespace: null,
      attributes: {},
      childNodes: [
        { nodeType: 3, namespace: null, attributes: {}, childNodes: [], data: "pending" },
      ],
    },
    "skia",
  );
  const rejected = request.catch((error: unknown) => error);
  await release();
  expect(await rejected).toBeInstanceOf(Error);
  const next = bindModuleWorkerFactory(factory);
  await next();
});
