import { expect, spyOn, test } from "bun:test";
import type {
  WidgetEvent,
  WidgetId,
  WidgetEventResponse,
} from "../../../platform/renderer/types.ts";
import { recordingEnvironment } from "../../test-environment.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { widgetKernel } from "../widget-kernel-access.ts";
import { Box } from "./box.ts";

const measuredBounds = { left: 2, top: 3, right: 82, bottom: 27, width: 80, height: 24 };
function measure<TTarget>(renderer: RecordingRenderer<TTarget>): void {
  const command = renderer.command.bind(renderer);
  renderer.command = (tree, request) =>
    request.type === "measure" ? { type: "rect", rect: measuredBounds } : command(tree, request);
}

const contextPress = (id: WidgetId): Extract<WidgetEvent, { type: "context-press" }> => ({
  type: "context-press",
  id,
  clientX: 30,
  clientY: 40,
  modifiers: { shift: false, ctrl: false, alt: false, meta: false },
});

test("right-click retains exact pending ownership before a handler disposes its widget", async () => {
  const host = recordingEnvironment();
  measure(host.renderer);
  const pending = Promise.withResolvers<undefined>();
  const failure = { contextMenu: "failed" };
  const samples: Array<{ x: number; y: number }> = [];
  const widget = new Box().onRightClick((sample) => {
    samples.push({ x: sample.x, y: sample.y });
    widget.dispose();
    return pending.promise;
  });
  host.environment.mount(widget);
  const own = spyOn(host.environment.retirement, "own");
  try {
    expect(host.renderer.emit(contextPress(widget.id))).toEqual({ type: "prevent-default" });
    expect(samples).toEqual([{ x: 30, y: 40 }]);
    expect(widget.lifecycle).toBe("disposed");
    expect(own.mock.calls.at(0)?.[0]).toBe(pending.promise);
    let finished = false;
    const retirement = host.environment.retirement.settled().then(
      () => {
        finished = true;
      },
      (error: unknown) => {
        finished = true;
        return error;
      },
    );
    await Promise.resolve();
    expect(finished).toBe(false);
    pending.reject(failure);
    expect(await retirement).toBe(failure);
  } finally {
    pending.resolve(undefined);
    own.mockRestore();
    widget.dispose();
    host.environment.dispose();
  }
});

test("right-click success remains owned until its original Promise settles", async () => {
  const host = recordingEnvironment();
  measure(host.renderer);
  const pending = Promise.withResolvers<undefined>();
  const widget = new Box().onRightClick(() => pending.promise);
  host.environment.mount(widget);
  try {
    expect(host.renderer.emit(contextPress(widget.id))).toEqual({ type: "prevent-default" });
    let finished = false;
    const retirement = host.environment.retirement.settled().then(() => {
      finished = true;
    });
    await Promise.resolve();
    expect(finished).toBe(false);
    pending.resolve(undefined);
    await retirement;
    expect(finished).toBe(true);
  } finally {
    pending.resolve(undefined);
    widget.dispose();
    host.environment.dispose();
  }
});

test("headless right-click observes one shared rejection and keeps its default reply", async () => {
  const renderer = new RecordingRenderer();
  measure(renderer);
  const pending = Promise.withResolvers<undefined>();
  const failure = { contextMenu: "unavailable" };
  const widget = new Box().onRightClick(() => pending.promise);
  const mounted = widgetKernel(widget).mount(renderer, "headless-context");
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    expect(renderer.emit(contextPress(widget.id))).toEqual({ type: "prevent-default" });
    expect(renderer.emit(contextPress(widget.id))).toEqual({ type: "prevent-default" });
    pending.reject(failure);
    await Bun.sleep(0);
    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith("[widget] action rejected:", failure);
  } finally {
    pending.resolve(undefined);
    log.mockRestore();
    mounted.dispose();
  }
});

test("right-click preserves synchronous explicit replies, default replies, and errors", () => {
  const replies: Array<WidgetEventResponse | undefined> = [
    undefined,
    { type: "consume" },
    { type: "prevent-default" },
    { type: "stop-propagation" },
  ];
  for (const reply of replies) {
    const renderer = new RecordingRenderer();
    measure(renderer);
    const widget = new Box().onRightClick(() => reply);
    const mounted = widgetKernel(widget).mount(renderer, "sync-context");
    try {
      expect(renderer.emit(contextPress(widget.id))).toEqual(reply ?? { type: "prevent-default" });
    } finally {
      mounted.dispose();
    }
  }
  const renderer = new RecordingRenderer();
  measure(renderer);
  const failure = new Error("right-click handler threw");
  const widget = new Box().onRightClick(() => {
    throw failure;
  });
  const mounted = widgetKernel(widget).mount(renderer, "throwing-context");
  try {
    expect(() => renderer.emit(contextPress(widget.id))).toThrow(failure);
  } finally {
    mounted.dispose();
  }
});
