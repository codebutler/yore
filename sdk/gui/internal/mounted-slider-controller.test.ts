import { describe, expect, test } from "bun:test";
import type {
  PreparedSliderProjection,
  SliderControlEffect,
  SliderProjectionValue,
} from "../../platform/renderer/slider-control-contract.ts";
import type { ControlState, WidgetEventResponse, WidgetId } from "../../platform/renderer/types.ts";
import {
  MountedSliderController,
  type MountedSliderHooks,
  type MountedSliderSnapshot,
} from "./mounted-slider-controller.ts";

const id = 1 as WidgetId;

class SliderHarness implements MountedSliderHooks {
  alive = true;
  route = 0;
  authoredRevision = 0;
  semantic: SliderProjectionValue = { id, value: "50", min: 0, max: 100, step: 1 };
  projected = this.semantic;
  active = false;
  events: string[] = [];
  releases: Array<{ operation: number; pointerId: number }> = [];
  failCommit = false;
  failRollback = false;
  failRelease = false;
  onInput: (() => void) | null = null;
  onChange: (() => void) | null = null;

  current = () => this.alive;
  eligible = () => this.alive;
  capture = () => {
    const route = this.route;
    return () => this.alive && route === this.route;
  };
  snapshot = (): MountedSliderSnapshot => ({
    ...this.semantic,
    authoredRevision: this.authoredRevision,
  });
  control = (): Readonly<ControlState> => ({
    value: this.semantic.value,
    min: this.semantic.min,
    max: this.semantic.max,
    step: this.semantic.step,
  });
  commitSemantic = (value: SliderProjectionValue, expected: number) => {
    if (expected !== this.authoredRevision) throw new Error("stale authored revision");
    this.semantic = value;
  };
  rollbackSemantic = (value: MountedSliderSnapshot) => {
    if (this.failRollback) throw new Error("semantic rollback failed");
    this.semantic = value;
  };
  prepareProjection = (
    _revision: number,
    value: SliderProjectionValue,
  ): PreparedSliderProjection => {
    const old = this.projected;
    return {
      commit: () => {
        if (this.failCommit) throw new Error("projection failed");
        this.projected = value;
      },
      rollback: () => {
        this.projected = old;
      },
      publish: () => this.events.push(`publish:${this.semantic.value}:${this.projected.value}`),
    };
  };
  causes: string[] = [];
  dispatchInput = (_value: SliderProjectionValue, cause: string): WidgetEventResponse => {
    this.causes.push(`input:${cause}`);
    this.events.push(`input:${this.semantic.value}:${this.projected.value}`);
    this.onInput?.();
    return { type: "ignored" };
  };
  dispatchChange = (_value: SliderProjectionValue, cause: string): WidgetEventResponse => {
    this.causes.push(`change:${cause}`);
    this.events.push(
      `change:${this.semantic.value}:${this.projected.value}:${String(this.active)}`,
    );
    this.onChange?.();
    return { type: "ignored" };
  };
  projectActive = (active: boolean) => {
    this.active = active;
    this.events.push(`active:${String(active)}`);
  };
  releaseLogicalCapture = (operation: number, pointerId: number) => {
    this.releases.push({ operation, pointerId });
    if (this.failRelease) throw new Error("release failed");
  };
  retire = () => {
    this.alive = false;
  };
}

const startShared = (controller: MountedSliderController) => {
  controller.receive({ type: "pointer-start", operation: 1, pointerId: 7, executor: "shared" });
  controller.receive({
    type: "capture-result",
    operation: 1,
    pointerId: 7,
    result: "confirmed",
    value: 50,
  });
};

describe("MountedSliderController", () => {
  test("reports what moved the slider: the pointer or a key", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    startShared(controller);
    controller.receive({ type: "user-input", operation: 1, value: 60 });
    controller.receive({
      type: "pointer-end",
      operation: 1,
      value: 60,
      executor: "shared",
      canceled: false,
    });
    controller.receive({ type: "key-start", operation: 2 });
    controller.receive({ type: "commit", operation: 2, value: 61, notification: "change" });
    expect(hooks.causes).toEqual(["input:pointer", "change:pointer", "change:key"]);
  });

  test("commits semantic and projection before input and stores dirty first", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    startShared(controller);
    hooks.onInput = () => {
      hooks.authoredRevision++;
      hooks.semantic = { ...hooks.semantic, value: "75" };
      controller.authored();
    };
    controller.receive({ type: "user-input", operation: 1, value: 60 });
    expect(hooks.events).toContain("input:60:60");
    controller.receive({
      type: "pointer-end",
      operation: 1,
      value: 75,
      executor: "shared",
      canceled: false,
    });
    expect(hooks.events.at(-1)).toBe("change:75:75:false");
  });

  test("clears old active projection before a reentrant change starts a new operation", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    startShared(controller);
    controller.receive({ type: "user-input", operation: 1, value: 60 });
    let nestedEffects: readonly SliderControlEffect[] = [];
    hooks.onChange = () => {
      nestedEffects = controller.receive({
        type: "pointer-start",
        operation: 2,
        pointerId: 8,
        executor: "shared",
      }).controlEffects;
    };
    controller.receive({
      type: "pointer-end",
      operation: 1,
      value: 60,
      executor: "shared",
      canceled: false,
    });
    expect(hooks.events).toContain("change:60:60:false");
    expect(hooks.active).toBeTrue();
    expect(nestedEffects.at(-1)).toEqual({
      type: "request-logical-capture",
      operation: 2,
      pointerId: 8,
    });
  });

  test("a throwing callback retires its route and a fresh operation recovers", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    startShared(controller);
    hooks.onInput = () => {
      throw new Error("input failed");
    };
    expect(() => controller.receive({ type: "user-input", operation: 1, value: 60 })).toThrow(
      "input failed",
    );
    expect(hooks.active).toBeFalse();
    expect(hooks.releases).toEqual([{ operation: 1, pointerId: 7 }]);
    hooks.onInput = null;
    controller.receive({ type: "key-start", operation: 2 });
    expect(() => controller.receive({ type: "user-input", operation: 2, value: 61 })).not.toThrow();
    expect(hooks.semantic.value).toBe("61");
  });

  test("projection failure restores semantic and host state; failed rollback retires", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    controller.receive({ type: "key-start", operation: 1 });
    hooks.failCommit = true;
    expect(() => controller.receive({ type: "user-input", operation: 1, value: 60 })).toThrow(
      "projection failed",
    );
    expect(hooks.semantic.value).toBe("50");
    expect(hooks.projected.value).toBe("50");
    expect(hooks.alive).toBeTrue();

    hooks.failRollback = true;
    controller.receive({ type: "key-start", operation: 2 });
    expect(() => controller.receive({ type: "user-input", operation: 2, value: 70 })).toThrow(
      "Slider projection rollback failed",
    );
    expect(hooks.alive).toBeFalse();
  });

  test("commit projection failure restores the pretransition ledger before recovery", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    controller.receive({ type: "key-start", operation: 1 });
    controller.receive({ type: "user-input", operation: 1, value: 60 });
    hooks.failCommit = true;
    expect(() =>
      controller.receive({ type: "commit", operation: 1, value: 70, notification: "change" }),
    ).toThrow("projection failed");
    expect(hooks.semantic.value).toBe("60");
    hooks.failCommit = false;

    controller.receive({ type: "key-start", operation: 2 });
    controller.receive({ type: "user-input", operation: 2, value: 70 });
    controller.receive({ type: "commit", operation: 2, value: 70, notification: "change" });
    expect(hooks.events).toContain("change:70:70:false");
  });

  test("captured route invalidation suppresses stale projection", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    startShared(controller);
    hooks.route++;
    const stale = controller.receive({ type: "user-input", operation: 1, value: 60 });
    expect(stale.nativeDefault).toBe("suppress");
    expect(hooks.semantic.value).toBe("50");
    expect(hooks.active).toBeFalse();
    expect(hooks.releases).toEqual([{ operation: 1, pointerId: 7 }]);
  });

  test("fraction interpolation and keys preserve existing extreme and page arithmetic", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    hooks.semantic = {
      id,
      value: "0",
      min: -1e308,
      max: 1e308,
      step: 1,
    };
    hooks.projected = hooks.semantic;
    expect(controller.valueForFraction(0.5)).toBe(0);

    hooks.semantic = { id, value: "4", min: 0, max: 10, step: 2 };
    expect(controller.valueForKey("PageDown")).toBe(2);
    // A declared page step wins over the tenth-of-range default.
    hooks.semantic = { id, value: "4", min: 0, max: 100, step: 1 };
    const control = hooks.control;
    hooks.control = () => ({ ...control(), pageStep: 25 });
    expect(controller.valueForKey("PageUp")).toBe(29);
    expect(controller.valueForKey("PageDown")).toBe(0);
    hooks.control = control;
    hooks.semantic = { id, value: "1e+308", min: 0, max: 1.7e308, step: 1e308 };
    expect(controller.valueForKey("ArrowRight")).toBe(1e308);
  });

  test("pointer supersession retires the old capture without disturbing a live key", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    startShared(controller);
    controller.receive({ type: "key-start", operation: 2 });
    const next = controller.receive({
      type: "pointer-start",
      operation: 3,
      pointerId: 8,
      executor: "shared",
    });
    expect(hooks.releases).toEqual([{ operation: 1, pointerId: 7 }]);
    expect(controller.pendingRouteCount).toBe(2);
    expect(next.controlEffects).toEqual([
      { type: "request-logical-capture", operation: 3, pointerId: 8 },
    ]);

    controller.receive({ type: "key-start", operation: 4 });
    expect(controller.pendingRouteCount).toBe(2);
  });

  test("change failure after terminal state still releases the old capture", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    startShared(controller);
    controller.receive({ type: "user-input", operation: 1, value: 60 });
    hooks.onChange = () => {
      throw new Error("change failed");
    };
    expect(() =>
      controller.receive({
        type: "pointer-end",
        operation: 1,
        value: 60,
        executor: "shared",
        canceled: false,
      }),
    ).toThrow("change failed");
    expect(hooks.active).toBeFalse();
    expect(hooks.releases).toEqual([{ operation: 1, pointerId: 7 }]);
    expect(controller.pendingRouteCount).toBe(0);
  });

  test("a change callback that starts a new pointer then throws preserves the new route", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    startShared(controller);
    controller.receive({ type: "user-input", operation: 1, value: 60 });
    let nestedEffects: readonly SliderControlEffect[] = [];
    hooks.onChange = () => {
      nestedEffects = controller.receive({
        type: "pointer-start",
        operation: 2,
        pointerId: 8,
        executor: "shared",
      }).controlEffects;
      throw new Error("change failed after restart");
    };
    expect(() =>
      controller.receive({
        type: "pointer-end",
        operation: 1,
        value: 60,
        executor: "shared",
        canceled: false,
      }),
    ).toThrow("change failed after restart");
    expect(nestedEffects).toEqual([
      { type: "request-logical-capture", operation: 2, pointerId: 8 },
    ]);
    expect(hooks.active).toBeTrue();
    expect(hooks.releases).toEqual([{ operation: 1, pointerId: 7 }]);
    expect(controller.pendingRouteCount).toBe(1);
  });

  test("stale and repeated starts cannot supersede a live confirmed pointer", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    startShared(controller);
    controller.receive({ type: "key-start", operation: 2 });
    controller.receive({ type: "commit", operation: 2, value: 50, notification: "none" });

    const stale = controller.receive({
      type: "pointer-start",
      operation: 0,
      pointerId: 8,
      executor: "shared",
    });
    const repeated = controller.receive({
      type: "pointer-start",
      operation: 1,
      pointerId: 7,
      executor: "shared",
    });
    expect(stale.controlEffects).toEqual([]);
    expect(repeated.controlEffects).toEqual([]);
    expect(hooks.releases).toEqual([]);
    expect(hooks.active).toBeTrue();
    expect(controller.pendingRouteCount).toBe(1);
  });

  test("an older unseen start cannot supersede a newer live operation", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    const newest = controller.receive({
      type: "pointer-start",
      operation: 10,
      pointerId: 7,
      executor: "shared",
    });
    expect(newest.controlEffects).toHaveLength(1);
    const stale = controller.receive({
      type: "pointer-start",
      operation: 1,
      pointerId: 8,
      executor: "shared",
    });
    expect(stale.controlEffects).toEqual([]);
    expect(hooks.releases).toEqual([]);
    expect(hooks.active).toBeTrue();
    expect(controller.pendingRouteCount).toBe(1);
  });

  test("authored projection rollback restores the clean commit baseline", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    hooks.semantic = { ...hooks.semantic, value: "75" };
    hooks.authoredRevision++;
    hooks.failCommit = true;
    expect(() => {
      controller.authored();
    }).toThrow("projection failed");
    expect(hooks.semantic.value).toBe("50");
    hooks.failCommit = false;

    startShared(controller);
    controller.receive({ type: "user-input", operation: 1, value: 75 });
    const end = controller.receive({
      type: "pointer-end",
      operation: 1,
      value: 75,
      executor: "shared",
      canceled: false,
    });
    expect(end.handled).toBeTrue();
    expect(hooks.events.some((event) => event.startsWith("change:75"))).toBeTrue();
  });

  test("lifetime retirement drains every route and retires after cleanup failure", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    startShared(controller);
    controller.receive({ type: "key-start", operation: 2 });
    hooks.failRelease = true;
    expect(() => {
      controller.retire(new Error("disposed"));
    }).toThrow("Slider lifetime retirement failed");
    expect(controller.pendingRouteCount).toBe(0);
    expect(hooks.releases).toEqual([{ operation: 1, pointerId: 7 }]);
    expect(hooks.alive).toBeFalse();
  });

  test("page keys step between page-stop marks, skipping the rest", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    hooks.semantic = { id, value: "1992", min: 1790, max: 2025, step: 1 };
    const control = hooks.control;
    hooks.control = () => ({
      ...control(),
      marks: [
        { value: 1992 },
        { value: 2000, tone: "hatched", pageStop: false },
        { value: 2006 },
        { value: 1850, tone: "none", label: "1850", pageStop: false },
      ],
    });
    expect(controller.pagesThroughPolicy()).toBe(true);
    expect(controller.ownsKeys()).toBe(false);
    expect(controller.valueForKey("PageUp")).toBe(2006);
    expect(controller.valueForKey("PageDown")).toBe(1992);
    hooks.semantic = { ...hooks.semantic, value: "2006" };
    // No page stop beyond: no change.
    expect(controller.valueForKey("PageUp")).toBe(2006);
    expect(controller.valueForKey("PageDown")).toBe(1992);
    hooks.semantic = { ...hooks.semantic, value: "1993" };
    expect(controller.valueForKey("PageDown")).toBe(1992);
    // Arrows and Home/End still move by value.
    expect(controller.valueForKey("ArrowRight")).toBe(1994);
    expect(controller.valueForKey("ArrowLeft")).toBe(1992);
    expect(controller.valueForKey("Home")).toBe(1790);
    expect(controller.valueForKey("End")).toBe(2025);
    // A mark off the step grid compares as the value it would snap to.
    hooks.semantic = { id, value: "10", min: 0, max: 100, step: 10 };
    hooks.control = () => ({ ...control(), marks: [{ value: 14 }, { value: 36 }] });
    expect(controller.valueForKey("PageUp")).toBe(40);
    // A mark outside the range is no stop.
    hooks.control = () => ({ ...control(), marks: [{ value: -20 }, { value: 36 }] });
    expect(controller.valueForKey("PageDown")).toBe(10);
    hooks.control = () => ({ ...control(), marks: [{ value: -20 }] });
    expect(controller.pagesThroughPolicy()).toBe(false);
    // No page-stop marks: the page step as before.
    hooks.control = () => ({ ...control(), marks: [{ value: 14, pageStop: false }] });
    expect(controller.pagesThroughPolicy()).toBe(false);
    expect(controller.valueForKey("PageUp")).toBe(20);
  });

  test("a drag fraction maps through the scale and snaps to step", () => {
    const hooks = new SliderHarness();
    const controller = new MountedSliderController(id, hooks);
    hooks.semantic = { id, value: "1992", min: 1790, max: 2025, step: 1 };
    const control = hooks.control;
    hooks.control = () => ({
      ...control(),
      scale: [
        { from: 1790, to: 1980, share: 0.2 },
        { from: 1980, to: 1992, share: 0.4 },
        { from: 1992, to: 2025, share: 0.4 },
      ],
    });
    expect(controller.ownsKeys()).toBe(true);
    expect(controller.valueForFraction(0)).toBe(1790);
    expect(controller.valueForFraction(0.2)).toBe(1980);
    expect(controller.valueForFraction(0.6)).toBe(1992);
    expect(controller.valueForFraction(1)).toBe(2025);
    // 0.41 is just past 1986 (0.4): snapped to the whole year.
    expect(controller.valueForFraction(0.41)).toBe(1986);
    expect(controller.valueForFraction(0.1)).toBe(1885);
    // Arrows move one value unit whatever the scale.
    expect(controller.valueForKey("ArrowRight")).toBe(1993);
  });
});
