/** @import * as RendererTypes from "../../../sdk/platform/renderer/types.ts" */
import { Slider } from "../../../sdk/gui/internal/widgets/slider.ts";
import { sliderState } from "../../../sdk/gui/internal/slider-model.ts";
import { createFixtureDomEnvironment as createDomUiEnvironment } from "./dom-owner.ts";
import { DomWidgetRenderer } from "../../../sdk/platform/renderer/dom/dom-renderer.ts";
import { sliderFixture } from "../../../sdk/gui/internal/fixtures/slider.ts";

export function mountSliderFixture() {
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:20px;top:20px;width:160px;height:104px;z-index:2147483647";
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  const fixture = sliderFixture();
  environment.mount(fixture.root);
  return {
    ...fixture,
    dispose() {
      environment.dispose();
      host.remove();
    },
  };
}

export function mountDomSliderCorrelationFixture() {
  const host = document.createElement("div");
  host.style.cssText =
    "position:fixed;left:220px;top:20px;width:160px;height:80px;z-index:2147483647;background:white";
  document.body.append(host);
  const renderer = new DomWidgetRenderer(undefined, "direct");
  const slider = new Slider(50, 50, 50, 1).w(129).h(18).controlId("slider-correlation");
  /** @type {{type:string;phase?:string|null;operation?:number;target?:boolean}[]} */
  const trace = [];
  let operation = 0;
  let failInput = false;
  /** @type {{type:"ignored"}} */
  const ignored = { type: "ignored" };
  const sink = new Proxy(
    {
      groupNamespace: "slider-correlation",
      beginSliderOperation: () => ++operation,
      /** @param {Parameters<RendererTypes.WidgetHostInputSink["slider"]>[0]} input */
      slider: (input) => {
        trace.push({
          type: input.type,
          phase: "phase" in input ? input.phase : null,
          operation: input.operation,
        });
        if (failInput && input.type === "slider-native-input") {
          failInput = false;
          throw new Error("injected Slider adapter correlation failure");
        }
        return { handled: true, response: ignored, nativeDefault: "allow", effects: [] };
      },
    },
    {
      get: (target, key) => {
        const value = /** @type {unknown} */ (Reflect.get(target, key));
        return value ?? (() => ignored);
      },
    },
  );
  const tree = renderer.mount(slider.snapshot(), host, () => ignored, sink);
  const projection = renderer.prepareSliderProjection(tree, 1, {
    id: slider.id,
    value: "50",
    min: 50,
    max: 50,
    step: 1,
  });
  projection.commit();
  projection.publish();
  const input = host.querySelector('input[type="range"]');
  input.addEventListener("pointerup", (event) =>
    trace.push({ type: "native-pointerup", target: event.target === input }),
  );
  return {
    input,
    trace,
    pending: () => {
      const current = tree.attachments.get(slider.id);
      return {
        operations: current.nativeSliderOperations?.size ?? 0,
        pointers: current.nativeSliderPointers?.size ?? 0,
      };
    },
    async rapidFailedPointer() {
      /** @param {ErrorEvent} event */
      const suppress = (event) => {
        if (
          (event.error instanceof Error ? event.error.message : event.message).includes(
            "adapter correlation failure",
          )
        )
          event.preventDefault();
      };
      addEventListener("error", suppress);
      failInput = true;
      /** @param {string} type @param {number} buttons */
      const pointer = (type, buttons) =>
        input.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            pointerId: 91,
            pointerType: "mouse",
            isPrimary: true,
            button: 0,
            buttons,
          }),
        );
      pointer("pointerdown", 1);
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      pointer("pointerup", 0);
      pointer("pointerdown", 1);
      input.dispatchEvent(new InputEvent("input", { bubbles: true }));
      pointer("pointerup", 0);
      await new Promise((resolve) => setTimeout(resolve, 20));
      removeEventListener("error", suppress);
      return { trace: [...trace], pending: this.pending() };
    },
    dispose() {
      renderer.unmount(tree);
      host.remove();
    },
  };
}

export function runSliderStateContract() {
  const cases = [
    { min: 0, max: 1000, step: 25, value: "500" },
    { min: 0, max: 1000, step: 25, value: "513" },
    { min: 0, max: 510, step: 25, value: "525" },
    { min: 0.1, max: 0.3, step: 0.1, value: "0.3" },
    { min: -5, max: 5, step: 2, value: "0" },
    { min: 0, max: 1, step: 3, value: "1" },
    { min: 10, max: 5, step: 1, value: "25" },
    { min: -10, max: 10, step: 0.25, value: "" },
    { min: -10, max: 10, step: 0, value: "1.5" },
    { min: 0, max: 2000000000000000, step: 1, value: "1234567890123456" },
    { min: 0, max: 1e-20, step: 1e-22, value: "9.9e-21" },
    { min: 0, max: 100, step: 1, value: "0x10" },
    { min: 0, max: 100, step: 1, value: "+10" },
  ];
  for (const control of cases) {
    const input = document.createElement("input");
    input.type = "range";
    for (const key of ["min", "max", "step"]) input[key] = String(control[key]);
    input.value = control.value;
    const expected = Number(input.value),
      actual = sliderState(control).value;
    if (actual !== expected)
      throw new Error(
        `Range normalization ${JSON.stringify(control)}: ${String(actual)} != ${String(expected)}`,
      );
  }
  const host = document.createElement("div");
  document.body.append(host);
  const environment = createDomUiEnvironment(host);
  const slider = new Slider(500, 0, 1000, 25);
  let inputs = 0;
  slider.onInput(() => inputs++);
  try {
    environment.mount(slider);
    const native = host.querySelector("input");
    const check = (value) => {
      if (native.value !== String(value) || slider.state.control.value !== String(value))
        throw new Error(
          `Slider retained/native mismatch: ${String(slider.state.control.value)}/${native.value}, expected ${String(value)}`,
        );
    };
    check(500);
    slider.control({ max: 2000, value: "1500" }).flush();
    check(1500);
    slider.control({ max: 510 }).flush();
    check(500);
    slider.control({ min: 0.1, max: 0.3, step: 0.1, value: "0.3" }).flush();
    check(0.3);
    if (inputs !== 0) throw new Error("Programmatic range normalization emitted input");
    return cases.length;
  } finally {
    environment.dispose();
    host.remove();
  }
}

export function runDomSliderProjectionContract() {
  const renderer = new DomWidgetRenderer(undefined, "direct");
  /** @type {{type:"ignored"}} */
  const ignored = { type: "ignored" };
  const sink = new Proxy(
    { groupNamespace: "slider-projection-contract" },
    {
      get: (target, key) => {
        const value = /** @type {unknown} */ (Reflect.get(target, key));
        return value ?? (() => ignored);
      },
    },
  );
  /** @param {number} value */
  const mount = (value) => {
    const host = document.createElement("div");
    document.body.append(host);
    const slider = new Slider(value, 0, 100, 1);
    const tree = renderer.mount(slider.snapshot(), host, () => ignored, sink);
    const input = host.querySelector('input[type="range"]');
    if (!(input instanceof HTMLInputElement)) throw new Error("Slider projection input missing");
    return { host, slider, tree, input };
  };
  const first = mount(50);
  const second = mount(20);
  const pending = mount(30);
  try {
    /** @param {ReturnType<typeof mount>} fixture @param {number} revision @param {number} value */
    const project = (fixture, revision, value) =>
      renderer.prepareSliderProjection(fixture.tree, revision, {
        id: fixture.slider.id,
        value: String(value),
        min: 0,
        max: 100,
        step: 1,
      });
    const firstInitial = project(first, 1, 50);
    const secondInitial = project(second, 1, 20);
    firstInitial.commit();
    secondInitial.commit();
    firstInitial.publish();
    secondInitial.publish();

    /** @param {HTMLInputElement} input */
    const readValue = (input) => input.value;
    first.input.value = "75";
    const rollback = project(first, 2, 80);
    rollback.commit();
    rollback.rollback();
    if (
      readValue(first.input) !== "50" ||
      first.input.getAttribute("aria-valuenow") !== "50" ||
      second.input.value !== "20"
    )
      throw new Error("Slider rollback did not restore independent accepted projections");

    let staleRejected = false;
    try {
      project(first, 2, 60);
    } catch {
      staleRejected = true;
    }
    if (!staleRejected) throw new Error("Slider projection accepted a stale revision");

    const originalSetAttribute = first.input.setAttribute.bind(first.input);
    let injected = true;
    first.input.setAttribute = (name, value) => {
      if (injected && name === "aria-valuenow") {
        injected = false;
        throw new Error("injected Slider projection failure");
      }
      originalSetAttribute(name, value);
    };
    const failed = project(first, 3, 90);
    let failure = "";
    try {
      failed.commit();
    } catch (error) {
      failure = String(error?.message ?? error);
      failed.rollback();
    } finally {
      first.input.setAttribute = originalSetAttribute;
    }
    if (
      failure !== "injected Slider projection failure" ||
      readValue(first.input) !== "50" ||
      first.input.min !== "0" ||
      first.input.max !== "100" ||
      first.input.step !== "1" ||
      first.input.getAttribute("aria-valuenow") !== "50"
    )
      throw new Error(`Slider failed projection rollback mismatch: ${failure}`);
    let malformedRejected = false;
    try {
      renderer.prepareSliderProjection(first.tree, 4, {
        id: first.slider.id,
        value: "NaN",
        min: 0,
        max: 100,
        step: 0,
      });
    } catch {
      malformedRejected = true;
    }
    if (!malformedRejected) throw new Error("Slider projection accepted malformed values");
    const pendingSetAttribute = pending.input.setAttribute.bind(pending.input);
    let failInitial = true;
    pending.input.setAttribute = (name, value) => {
      if (failInitial && name === "aria-valuenow") {
        failInitial = false;
        throw new Error("injected initial Slider projection failure");
      }
      pendingSetAttribute(name, value);
    };
    const failedInitial = project(pending, 1, 30);
    try {
      failedInitial.commit();
    } catch {
      failedInitial.rollback();
    } finally {
      pending.input.setAttribute = pendingSetAttribute;
    }
    renderer.apply(pending.tree, [
      { type: "control", id: pending.slider.id, changes: { readOnly: true } },
      { type: "semantics", id: pending.slider.id, changes: { label: "Pending Slider" } },
    ]);
    const unrelatedIsolated = pending.input.disabled && pending.input.tabIndex === -1;
    const pendingUnavailable = !renderer.readInputAvailability(pending.tree, pending.slider.id)
      .displayed;
    renderer.apply(pending.tree, [
      { type: "control", id: pending.slider.id, changes: { enabled: true } },
      { type: "semantics", id: pending.slider.id, changes: { tabIndex: 2 } },
    ]);
    const isolated = pending.input.disabled && pending.input.tabIndex === -1;
    const retryInitial = project(pending, 2, 30);
    retryInitial.commit();
    retryInitial.publish();
    const released = !pending.input.disabled && pending.input.tabIndex === 2;
    return {
      first: first.input.value,
      second: second.input.value,
      failure,
      staleRejected,
      malformedRejected,
      isolated,
      released,
      unrelatedIsolated,
      pendingUnavailable,
    };
  } finally {
    renderer.unmount(first.tree);
    renderer.unmount(second.tree);
    renderer.unmount(pending.tree);
    first.host.remove();
    second.host.remove();
    pending.host.remove();
  }
}
