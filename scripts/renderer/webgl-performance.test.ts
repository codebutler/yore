import { expect, test } from "bun:test";
import { captureWebGLCalls } from "./webgl-performance.ts";

test("GL census preserves receivers, returns, exceptions and restores descriptors", async () => {
  class Context {
    canvas = { width: 20, height: 10, isConnected: false };
    bufferData(_target: number, data: Uint8Array) {
      return data.length + this.canvas.width;
    }
    getError() {
      throw new Error("driver failure");
    }
  }
  const original = Object.getOwnPropertyDescriptor(Context.prototype, "bufferData");
  const a = new Context(),
    b = new Context();
  let clock = 0;
  const captured = await captureWebGLCalls(
    async () => {
      expect(a.bufferData(1, new Uint8Array(12))).toBe(32);
      b.bufferData(1, new Uint8Array(3));
      expect(() => {
        a.getError();
      }).toThrow("driver failure");
      expect(captureWebGLCalls(async () => {}, [Context.prototype])).rejects.toThrow(
        "already active",
      );
      await Promise.resolve();
      return 42;
    },
    [Context.prototype, Context.prototype],
    () => clock++,
  );
  expect(captured.result).toBe(42);
  expect(captured.webgl.contexts).toHaveLength(2);
  expect(captured.webgl.contexts[0].methods.bufferData).toEqual({
    calls: 1,
    suppliedViewBytes: 12,
    bufferUploadBytes: 12,
    queryIssueMs: 0,
  });
  expect(captured.webgl.contexts[0].methods.getError.queryIssueMs).toBe(1);
  expect(captured.webgl.contexts[0].methods.getError.firstStack).toContain("captureWebGLCalls");
  expect(Object.getOwnPropertyDescriptor(Context.prototype, "bufferData")).toEqual(original);
  expect(
    captureWebGLCalls(() => Promise.reject(new Error("capture failed")), [Context.prototype]),
  ).rejects.toThrow("capture failed");
  await Promise.resolve();
  expect(Object.getOwnPropertyDescriptor(Context.prototype, "bufferData")).toEqual(original);
});

test("buffer byte counts honor WebGL2 heap offset and length overloads", async () => {
  class Context {
    bufferSubData(..._args: unknown[]) {}
    bufferData(..._args: unknown[]) {}
  }
  const gl = new Context();
  const result = await captureWebGLCalls(async () => {
    gl.bufferSubData(1, 0, new Float32Array(1000), 10, 4);
    gl.bufferSubData(1, 0, new Uint8Array(1000), 980, 0);
    gl.bufferData(1, new Uint16Array(1000), 2, 999);
    gl.bufferData(1, 1000, 2); // Storage allocation, no uploaded source bytes.
    return Promise.resolve();
  }, [Context.prototype]);
  const methods = result.webgl.contexts[0].methods;
  expect(methods.bufferSubData.bufferUploadBytes).toBe(36);
  expect(methods.bufferSubData.suppliedViewBytes).toBe(5000);
  expect(methods.bufferData.bufferUploadBytes).toBe(2);
});

test("clear labels do not invent pre-capture GL state or framebuffer dimensions", async () => {
  class Context {
    clear(..._args: number[]) {}
    viewport(..._args: number[]) {}
    scissor(..._args: number[]) {}
    enable(..._args: number[]) {}
    disable(..._args: number[]) {}
  }
  const gl = new Context();
  const result = await captureWebGLCalls(async () => {
    gl.clear(16384);
    gl.viewport(0, 0, 32, 16);
    gl.scissor(2, 3, 8, 4);
    gl.enable(0x0c11);
    gl.clear(16384);
    gl.disable(0x0c11);
    gl.clear(16384);
    return Promise.resolve();
  }, [Context.prototype]);
  expect(result.webgl.contexts[0].clearsByLastViewport).toEqual({
    "unknown scissor=unknown mask=16384": 1,
    "32x16 scissor=8x4 mask=16384": 1,
    "32x16 scissor=off mask=16384": 1,
  });
});
