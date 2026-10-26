import { expect, test } from "bun:test";
import { openNativeWorkerWebGL } from "./worker-webgl.ts";

test("version 2 on a v1 surface is null, before any FFI is touched", () => {
  // The library path does not exist: reaching openDrawingBuffer would throw.
  const view = openNativeWorkerWebGL(
    {
      type: "native-webgl-surface",
      surface: 1,
      width: 16,
      height: 16,
      library: "/nonexistent/libhost.dylib",
      angleDirectory: "/nonexistent/angle",
      module: "file:///nonexistent.ts",
      version: 1,
    },
    {},
    { version: 2 },
  );
  expect(view).toBeNull();
});
