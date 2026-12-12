import { describe, expect, test } from "bun:test";
import {
  createGeckoEngineAdapter,
  detectGeckoCapabilities,
  type GeckoEngineInstance,
} from "./engine-adapter.ts";

function makeHostStub() {
  const logicalSizes: Array<[number, number]> = [];
  const dispatched: Record<string, unknown>[] = [];
  return {
    logicalSizes,
    dispatched,
    setLogicalSize(width: number, height: number) {
      logicalSizes.push([width, height]);
    },
    dispatchInput(data: Record<string, unknown>) {
      dispatched.push(data);
    },
  };
}

describe("Gecko worker engine adapter (DPR + OP_IME + legacy fallback)", () => {
  test("propagates HiDPI DPR on init, 3-arg resize, and DPR change, and routes full OP_IME lifecycle", async () => {
    const calls: unknown[] = [];
    const modernEngine: GeckoEngineInstance = {
      init: () => Promise.resolve(),
      load: () => Promise.resolve(),
      resize(w: number, h: number, dpr?: number) {
        calls.push(["resize", w, h, dpr]);
        return Promise.resolve();
      },
      setDevicePixelRatio(dpr: number) {
        calls.push(["setDevicePixelRatio", dpr]);
        return Promise.resolve();
      },
      imeStart() {
        calls.push(["imeStart"]);
        return Promise.resolve();
      },
      imeUpdate(text, options) {
        calls.push(["imeUpdate", text, options]);
        return Promise.resolve();
      },
      imeCommit(text) {
        calls.push(["imeCommit", text]);
        return Promise.resolve();
      },
      imeCommitAsIs() {
        calls.push(["imeCommitAsIs"]);
        return Promise.resolve();
      },
      imeCancel() {
        calls.push(["imeCancel"]);
        return Promise.resolve();
      },
      queryImeState() {
        calls.push(["queryImeState"]);
        return Promise.resolve({
          editable: true,
          editableKind: "text",
          composing: true,
          rect: { x: 88, y: 144, width: 24, height: 18 },
        });
      },
      destroy() {},
      evalChrome: () => Promise.resolve(""),
      save: () => Promise.resolve(),
    };

    const host = makeHostStub();
    const adapter = createGeckoEngineAdapter(modernEngine, host, {
      width: 800,
      height: 600,
      dpr: 2,
    });

    expect(detectGeckoCapabilities(modernEngine)).toEqual({ dpr: true, ime: true });
    expect(adapter.capabilities).toEqual({ dpr: true, ime: true });
    expect(adapter.dpr).toBe(2);
    expect(host.logicalSizes).toEqual([[800, 600]]);

    // 3-arg resize with new DPR (fractional 1.5x).
    await adapter.resize(1024, 768, 1.5);
    expect(adapter.logicalWidth).toBe(1024);
    expect(adapter.logicalHeight).toBe(768);
    expect(adapter.dpr).toBe(1.5);
    expect(host.logicalSizes).toEqual([
      [800, 600],
      [1024, 768],
    ]);

    // DPR-only change (clamped to [0.5, 4.0]).
    await adapter.setDevicePixelRatio(5);
    expect(adapter.dpr).toBe(4);
    await adapter.setDevicePixelRatio(0.2);
    expect(adapter.dpr).toBe(0.5);

    // Full OP_IME lifecycle (start -> update with clauses -> commit / commit-as-is / cancel).
    await adapter.dispatchIme({ type: "ime", action: "start" });
    await adapter.dispatchIme({
      type: "ime",
      action: "update",
      text: "にほん",
      options: { clauses: [{ start: 0, end: 3, type: "raw" }], caret: 3 },
    });
    await adapter.dispatchIme({ type: "ime", action: "commit", text: "日本" });
    await adapter.dispatchIme({ type: "ime", action: "commit-as-is" });
    await adapter.dispatchIme({ type: "ime", action: "cancel" });

    const queried = await adapter.queryImeState();
    expect(queried).toEqual({
      editable: true,
      editableKind: "text",
      composing: true,
      rect: { x: 88, y: 144, width: 24, height: 18 },
    });

    // Legacy OP_KEY text fallback must NOT fire when OP_IME is supported.
    expect(host.dispatched).toEqual([]);
    expect(calls).toEqual([
      ["resize", 1024, 768, 1.5],
      ["setDevicePixelRatio", 4],
      ["setDevicePixelRatio", 0.5],
      ["imeStart"],
      ["imeUpdate", "にほん", { clauses: [{ start: 0, end: 3, type: "raw" }], caret: 3 }],
      ["imeCommit", "日本"],
      ["imeCommitAsIs"],
      ["imeCancel"],
      ["queryImeState"],
    ]);
  });

  test("falls back gracefully to 1x 2-arg resize and OP_KEY committed text on legacy gecko.mjs builds", async () => {
    const resizeCalls: unknown[][] = [];
    const legacyEngine: GeckoEngineInstance = {
      init: () => Promise.resolve(),
      load: () => Promise.resolve(),
      resize(...args: unknown[]) {
        resizeCalls.push(args);
        return Promise.resolve();
      },
      destroy() {},
      evalChrome: () => Promise.resolve(""),
      save: () => Promise.resolve(),
    };

    const host = makeHostStub();
    const adapter = createGeckoEngineAdapter(legacyEngine, host, {
      width: 640,
      height: 480,
      dpr: 2,
    });

    expect(adapter.capabilities).toEqual({ dpr: false, ime: false });
    expect(adapter.dpr).toBe(1);

    // Resize passes only 2 args (w, h) to legacy engines.
    await adapter.resize(900, 700, 2);
    expect(resizeCalls).toEqual([[900, 700]]);
    expect(host.logicalSizes).toEqual([
      [640, 480],
      [900, 700],
    ]);

    // DPR change is a clean no-op on legacy engines.
    await adapter.setDevicePixelRatio(2);
    expect(adapter.dpr).toBe(1);
    expect(resizeCalls).toEqual([[900, 700]]);

    // OP_IME start/update/cancel are ignored; commit falls back to OP_KEY text input.
    await adapter.dispatchIme({ type: "ime", action: "start" });
    await adapter.dispatchIme({ type: "ime", action: "update", text: "にほ" });
    await adapter.dispatchIme({ type: "ime", action: "cancel" });
    await adapter.dispatchIme({ type: "ime", action: "commit", text: "日本" });
    expect(host.dispatched).toEqual([{ ev: "text", text: "日本" }]);

    // queryImeState returns null when absent.
    expect(await adapter.queryImeState()).toBeNull();
  });
});
