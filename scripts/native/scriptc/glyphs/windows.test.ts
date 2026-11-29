import { rejects } from "node:assert/strict";
import { expect, test } from "bun:test";
import { recordingWindowEnvironment } from "../../../../sdk/gui/test-environment.ts";
import { createSingleAppWindows } from "./windows.ts";
import type { WindowDocument } from "../../../../sdk/gui/document.ts";

test("a real toolkit singleton retains its window through hide/show and closes its owned mount", async () => {
  const host = recordingWindowEnvironment(640, 540);
  const windows = createSingleAppWindows("example", host.environment);
  let setups = 0;
  const manifest = {
    app: "example",
    title: "Example",
    singleton: true,
    setup() {
      setups++;
    },
  };
  try {
    const first = await windows.context.windows.mount(manifest);
    windows.context.windows.show(first);
    windows.context.windows.hide(first);
    host.scheduler.advance(500);
    expect(first.frameState().minimized).toBe(true);
    const second = await windows.context.windows.mount(manifest);
    expect(second).toBe(first);
    expect(setups).toBe(1);
    windows.context.windows.show(second);
    expect(first.frameState().visible).toBe(true);
    expect(await windows.context.windows.close(first)).toBe(true);
    expect(windows.context.windows.windows()).toEqual([]);
    expect(host.environment.mountedRoots).toBe(0);
  } finally {
    windows.dispose();
    host.environment.dispose();
  }
});

test("a failing app setup rolls back semantic registration and the environment mount", async () => {
  const host = recordingWindowEnvironment(640, 540);
  const windows = createSingleAppWindows("example", host.environment);
  const failure = new Error("setup failed");
  try {
    await rejects(
      windows.context.windows.mount({
        app: "example",
        title: "Failure",
        setup() {
          throw failure;
        },
      }),
      (error: unknown) => {
        expect(error).toBe(failure);
        return true;
      },
    );
    expect(windows.context.windows.windows()).toEqual([]);
    expect(windows.system.windows()).toEqual([]);
    expect(host.environment.mountedRoots).toBe(0);
  } finally {
    windows.dispose();
    host.environment.dispose();
  }
});

test("a document window is refused, naming the missing capability", async () => {
  const host = recordingWindowEnvironment(640, 540);
  const windows = createSingleAppWindows("example", host.environment);
  try {
    const refused = await windows.context.windows
      .mount({
        app: "example",
        title: "Doc",
        // Only its presence matters: the host refuses before reading it.
        document: {} as WindowDocument,
      })
      .then(
        () => null,
        (error: unknown) => error,
      );
    expect(refused).toMatchObject({
      message: "Document windows are not supported in the native single-app host",
    });
    expect(windows.context.windows.windows()).toEqual([]);
    expect(host.environment.mountedRoots).toBe(0);
  } finally {
    windows.dispose();
    host.environment.dispose();
  }
});
