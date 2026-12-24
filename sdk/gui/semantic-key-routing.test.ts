import { fixturePromise } from "../std/testing/promise.ts";
import { required as requiredFixtureValue } from "../std/testing/required.ts";
import { TestWidgetNode } from "./internal/test-widget-node.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { UiEnvironment } from "../platform/ui-environment.ts";
import { UiKeyboard } from "../platform/ui-keyboard.ts";
import { ManualUiScheduler } from "../platform/ui-scheduler.ts";
import { themePalette } from "../platform/theme-palette.ts";
import type { KeyInput } from "../platform/keyboard.ts";
import type { RendererInputConfig, WidgetId } from "../platform/renderer/types.ts";
import { windowSystem } from "./internal/window-system.ts";
import { Box, Input, Window } from "./toolkit.ts";
import { RecordingRenderer, type RecordingTree } from "./widget-kernel.ts";

const brokerInputConfig: RendererInputConfig = {
  keyboardDelivery: "broker",
  tabExecutor: "shared",
  buttonExecutor: { pointer: "shared", key: "shared", programmatic: "shared" },
  checkExecutor: {
    checkbox: { pointer: "shared", key: "shared", programmatic: "shared" },
    radio: { pointer: "shared", key: "shared", programmatic: "shared", arrows: "shared" },
  },
  sliderExecutor: { pointer: "shared", key: "shared" },
  editingExecutor: "shared",
  scrollExecutor: { wheel: "shared", key: "shared", reveal: "shared" },
};

const key = (kind: "down" | "up", value: string, repeat = false): KeyInput => ({
  kind,
  key: value,
  code: value === " " ? "Space" : value,
  keyCode: value === " " ? 32 : 0,
  location: 0,
  repeat,
  shift: false,
  alt: false,
  ctrl: false,
  meta: false,
  inText: false,
  composing: false,
  preventDefault() {},
  stopPropagation() {},
  consume() {},
});

function brokerEnvironment(renderer: RecordingRenderer) {
  const keyboard = new UiKeyboard();
  const scheduler = new ManualUiScheduler();
  const environment = new UiEnvironment(
    {
      geometry: {
        read: () => ({ width: 320, height: 240, scale: 1 }),
        subscribe: () => () => {},
      },
      preferences: {
        read: () => ({
          palette: themePalette("light"),
          colorScheme: "light" as const,
          reducedMotion: true,
        }),
        subscribe: () => () => {},
      },
      scheduler,
      keyboard,
      assets: { read: () => fixturePromise(() => new Uint8Array()) },
      fonts: { ready: async () => {} },
    },
    (root, owner, options) => widgetKernel(root).mount(renderer, "recording", owner, options),
    () => {
      keyboard.dispose();
      scheduler.dispose();
    },
  );
  return { environment, keyboard };
}

class ThrowingKeyProjectionRenderer extends RecordingRenderer {
  throwButton = true;
  throwCheck = true;

  constructor() {
    super(brokerInputConfig);
  }

  override projectButtonPressed(tree: RecordingTree, id: WidgetId, pressed: boolean): void {
    super.projectButtonPressed(tree, id, pressed);
    if (pressed && this.throwButton) {
      this.throwButton = false;
      throw new Error("button projection failed");
    }
  }

  override projectCheckPressed(tree: RecordingTree, id: WidgetId, pressed: boolean): void {
    super.projectCheckPressed(tree, id, pressed);
    if (pressed && this.throwCheck) {
      this.throwCheck = false;
      throw new Error("check projection failed");
    }
  }
}

class ObservableAvailabilityRenderer extends RecordingRenderer {
  onAvailability: ((tree: RecordingTree, id: WidgetId) => void) | undefined;

  constructor() {
    super(brokerInputConfig);
  }

  override readInputAvailability(tree: RecordingTree, id: WidgetId) {
    this.onAvailability?.(tree, id);
    return { attached: true as const, displayed: true as const };
  }
}

test("broker journals a Button key arm before projection and retires the exact failed operation", () => {
  const renderer = new ThrowingKeyProjectionRenderer();
  const { environment, keyboard } = brokerEnvironment(renderer);
  const button = new TestWidgetNode("button");
  environment.mount(button);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: button.id, focused: true });

  expect(() => keyboard.dispatch(key("down", " "))).toThrow("button projection failed");
  expect(inputs.heldKeyOperations(button.id)).toEqual([]);
  expect(renderer.projectedButtonPressed).toEqual([
    { id: button.id, pressed: true },
    { id: button.id, pressed: false },
  ]);

  keyboard.dispatch(key("down", " "));
  keyboard.dispatch(key("up", " "));
  expect(inputs.heldKeyOperations(button.id)).toEqual([]);
  environment.dispose();
});

test("keys go to the window again when the widget that had them is disposed", () => {
  const renderer = new RecordingRenderer(brokerInputConfig);
  const { environment, keyboard } = brokerEnvironment(renderer);
  const heard: string[] = [];
  const field = new Input();
  const panel = new Box().child(field);
  const window = new Window().child(panel);
  window.onKey((e) => {
    heard.push(e.key);
    return { type: "ignored" };
  });
  environment.mount(window);
  windowSystem(window).reveal(false).selectInputLead(true);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: field.id, focused: true });

  panel.dispose();
  // The renderer says so afterwards, of a widget that is gone.
  inputs.observeFocus({ id: field.id, focused: false });
  keyboard.dispatch(key("down", "b"));
  keyboard.dispatch(key("up", "b"));
  expect(heard).toEqual(["b"]);
  environment.dispose();
});

test("broker journals a check key channel before projection and clears a failed channel for retry", () => {
  const renderer = new ThrowingKeyProjectionRenderer();
  const { environment, keyboard } = brokerEnvironment(renderer);
  const check = new TestWidgetNode("checkbox").control({ checked: false });
  environment.mount(check);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: check.id, focused: true });

  expect(() => keyboard.dispatch(key("down", " "))).toThrow("check projection failed");
  expect(inputs.heldKeyOperations(check.id)).toEqual([]);
  expect(renderer.projectedCheckPressed).toEqual([
    { id: check.id, pressed: true },
    { id: check.id, pressed: false },
  ]);

  keyboard.dispatch(key("down", " "));
  keyboard.dispatch(key("up", " "));
  expect(check.state.control.checked).toBe(true);
  environment.dispose();
});

test("broker journals a Slider key operation before its public callback and leaves no failed route", () => {
  const renderer = new ThrowingKeyProjectionRenderer();
  const { environment, keyboard } = brokerEnvironment(renderer);
  let throwInput = true;
  const slider = new TestWidgetNode("slider")
    .control({ value: "5", min: 0, max: 10, step: 1 })
    .onInputEvent(() => {
      if (throwInput) {
        throwInput = false;
        throw new Error("slider input failed");
      }
    });
  environment.mount(slider);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: slider.id, focused: true });

  expect(() => keyboard.dispatch(key("down", "ArrowRight"))).toThrow("slider input failed");
  expect(inputs.heldKeyOperations(slider.id)).toEqual([]);

  keyboard.dispatch(key("down", "ArrowRight"));
  keyboard.dispatch(key("up", "ArrowRight"));
  expect(slider.state.control.value).toBe("7");
  environment.dispose();
});

test("an operation committed after pre-admission focus invalidation is still journaled and retired", () => {
  const renderer = new ObservableAvailabilityRenderer();
  const { environment, keyboard } = brokerEnvironment(renderer);
  const button = new TestWidgetNode("button");
  environment.mount(button);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: button.id, focused: true });
  renderer.onAvailability = (tree, id) => {
    renderer.onAvailability = undefined;
    tree.inputs.observeFocus({ id, focused: false });
  };

  keyboard.dispatch(key("down", " "));

  expect(inputs.heldKeyOperations(button.id)).toEqual([]);
  expect(renderer.projectedButtonPressed).toEqual([
    { id: button.id, pressed: true },
    { id: button.id, pressed: false },
  ]);
  keyboard.dispatch(key("up", " "));
  expect(keyboard.activeSequenceCount).toBe(0);
  environment.dispose();
});

test("focus eligibility reentry cannot publish a stale same-widget focus gain", () => {
  const renderer = new ObservableAvailabilityRenderer();
  const { environment } = brokerEnvironment(renderer);
  const secondFocus: boolean[] = [];
  const first = new TestWidgetNode("button");
  const second = new TestWidgetNode("button").onFocusEvent(({ focused }) =>
    secondFocus.push(focused),
  );
  environment.mount(new TestWidgetNode("column").append(first).append(second));
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: first.id, focused: true });
  renderer.onAvailability = (tree, id) => {
    if (id !== second.id) return;
    renderer.onAvailability = undefined;
    tree.inputs.observeFocus({ id, focused: false });
    tree.inputs.observeFocus({ id, focused: true });
  };

  inputs.observeFocus({ id: second.id, focused: true });

  expect(secondFocus).toEqual([false, true]);
  environment.dispose();
});

test("focus-loss refocus and replacement key acquisition survive stale route retirement", () => {
  const renderer = new RecordingRenderer(brokerInputConfig);
  const { environment, keyboard } = brokerEnvironment(renderer);
  let inputs: RecordingTree["inputs"];
  let replace = true;
  const button = new TestWidgetNode("button").onFocusEvent(({ focused }) => {
    if (focused || !replace) return;
    replace = false;
    inputs.observeFocus({ id: button.id, focused: true });
    keyboard.dispatch(key("down", " "));
  });
  environment.mount(button);
  inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: button.id, focused: true });
  keyboard.dispatch(key("down", " "));

  inputs.observeFocus({ id: button.id, focused: false });

  expect(inputs.heldKeyOperations(button.id)).toHaveLength(1);
  expect(keyboard.activeSequenceCount).toBe(1);
  keyboard.dispatch(key("up", " "));
  expect(inputs.heldKeyOperations(button.id)).toEqual([]);
  environment.dispose();
});

test("a replacement Button down acquired inside old projection survives the old failure", () => {
  class ReplacementProjectionRenderer extends RecordingRenderer {
    keyboard: UiKeyboard | undefined;
    replace = true;

    constructor() {
      super(brokerInputConfig);
    }

    override projectButtonPressed(tree: RecordingTree, id: WidgetId, pressed: boolean): void {
      super.projectButtonPressed(tree, id, pressed);
      if (!pressed || !this.replace) return;
      this.replace = false;
      requiredFixtureValue(
        this.keyboard,
        "a replacement Button down acquired inside old projection survives the old failure requires this.keyboard",
      ).dispatch(key("down", " "));
      throw new Error("old Button projection failed");
    }
  }
  const renderer = new ReplacementProjectionRenderer();
  const { environment, keyboard } = brokerEnvironment(renderer);
  renderer.keyboard = keyboard;
  const button = new TestWidgetNode("button");
  environment.mount(button);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: button.id, focused: true });

  expect(() => keyboard.dispatch(key("down", " "))).toThrow("old Button projection failed");
  expect(inputs.heldKeyOperations(button.id)).toHaveLength(1);
  expect(keyboard.activeSequenceCount).toBe(1);
  keyboard.dispatch(key("up", " "));
  expect(inputs.heldKeyOperations(button.id)).toEqual([]);
  environment.dispose();
});

test("attachment movement retires only the captured Button sequence", () => {
  const renderer = new RecordingRenderer(brokerInputConfig);
  const { environment, keyboard } = brokerEnvironment(renderer);
  const left = new TestWidgetNode("column");
  const right = new TestWidgetNode("column");
  const button = new TestWidgetNode("button");
  left.append(button);
  environment.mount(new TestWidgetNode("row").append(left).append(right));
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: button.id, focused: true });
  keyboard.dispatch(key("down", " "));

  right.append(button);

  expect(inputs.heldKeyOperations(button.id)).toEqual([]);
  keyboard.dispatch(key("up", " "));
  expect(keyboard.activeSequenceCount).toBe(0);
  environment.dispose();
});

test("root removal retires a held operation and terminal key-up leaves no broker route", () => {
  const renderer = new RecordingRenderer(brokerInputConfig);
  const { environment, keyboard } = brokerEnvironment(renderer);
  const button = new TestWidgetNode("button");
  const mounted = environment.mount(button);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: button.id, focused: true });
  keyboard.dispatch(key("down", " "));

  mounted.dispose();

  expect(inputs.heldKeyOperations(button.id)).toEqual([]);
  keyboard.dispatch(key("up", " "));
  expect(keyboard.activeSequenceCount).toBe(0);
  environment.dispose();
});

test("focus retirement during terminal key-up cleans the exact operation once", () => {
  const renderer = new RecordingRenderer(brokerInputConfig);
  const { environment, keyboard } = brokerEnvironment(renderer);
  let inputs: RecordingTree["inputs"];
  const button = new TestWidgetNode("button").onKeyEvent(({ kind }) => {
    if (kind === "up") inputs.observeFocus({ id: button.id, focused: false });
  });
  environment.mount(button);
  inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: button.id, focused: true });
  keyboard.dispatch(key("down", " "));

  keyboard.dispatch(key("up", " "));

  expect(inputs.heldKeyOperations(button.id)).toEqual([]);
  expect(keyboard.activeSequenceCount).toBe(0);
  expect(renderer.projectedButtonPressed).toEqual([
    { id: button.id, pressed: true },
    { id: button.id, pressed: false },
  ]);
  environment.dispose();
});

test("nested terminal key-up followed by outer Button admission and focus loss cannot strand input", () => {
  class FocusInvalidatingProjectionRenderer extends RecordingRenderer {
    constructor() {
      super(brokerInputConfig);
    }

    override projectButtonPressed(tree: RecordingTree, id: WidgetId, pressed: boolean): void {
      super.projectButtonPressed(tree, id, pressed);
      if (pressed) tree.inputs.observeFocus({ id, focused: false });
    }
  }
  const renderer = new FocusInvalidatingProjectionRenderer();
  const { environment, keyboard } = brokerEnvironment(renderer);
  let nested = false;
  const button = new TestWidgetNode("button").onKeyEvent(({ kind }) => {
    if (!nested && kind === "down") {
      nested = true;
      keyboard.dispatch(key("up", " "));
    }
  });
  environment.mount(button);
  const inputs = renderer.mounts[0].inputs;
  inputs.observeFocus({ id: button.id, focused: true });

  keyboard.dispatch(key("down", " "));

  expect(inputs.heldKeyOperations(button.id)).toEqual([]);
  expect(keyboard.activeSequenceCount).toBe(0);
  expect(renderer.projectedButtonPressed).toEqual([
    { id: button.id, pressed: true },
    { id: button.id, pressed: false },
  ]);
  environment.dispose();
});

test("broker routes and operation journals remain isolated between environments", () => {
  const rendererA = new RecordingRenderer(brokerInputConfig);
  const rendererB = new RecordingRenderer(brokerInputConfig);
  const first = brokerEnvironment(rendererA);
  const second = brokerEnvironment(rendererB);
  const buttonA = new TestWidgetNode("button");
  const buttonB = new TestWidgetNode("button");
  first.environment.mount(buttonA);
  second.environment.mount(buttonB);
  const inputsA = rendererA.mounts[0].inputs;
  const inputsB = rendererB.mounts[0].inputs;
  inputsA.observeFocus({ id: buttonA.id, focused: true });
  inputsB.observeFocus({ id: buttonB.id, focused: true });

  first.keyboard.dispatch(key("down", " "));
  expect(inputsA.heldKeyOperations(buttonA.id)).toHaveLength(1);
  expect(inputsB.heldKeyOperations(buttonB.id)).toEqual([]);
  first.environment.dispose();

  second.keyboard.dispatch(key("down", " "));
  expect(inputsB.heldKeyOperations(buttonB.id)).toHaveLength(1);
  second.keyboard.dispatch(key("up", " "));
  expect(inputsB.heldKeyOperations(buttonB.id)).toEqual([]);
  second.environment.dispose();
});
