import { calculatedLength, percent, px } from "./widget.ts";
import { expect, test } from "bun:test";
import { signal } from "../../../std/signal.ts";
import { RecordingRenderer } from "../../widget-kernel.ts";
import { Button } from "./button.ts";

const bounds = { left: 10, top: 20, right: 40, bottom: 50, width: 30, height: 30 };
const modifiers = { shift: true, alt: false, ctrl: true, meta: false };

test("Button keeps semantic labels distinct from paint recipes", () => {
  const labeled = new Button("Save");
  const ghost = new Button("ghost-button");

  expect(labeled.state.content.text).toBe("Save");
  expect(labeled.state.paint.recipe).toBe("button");
  expect(labeled.state.control).toMatchObject({ enabled: true, buttonType: "button" });
  expect(ghost.state.content.text).toBeUndefined();
  expect(ghost.state.paint.recipe).toBe("ghost-button");
});

test("Button exposes native type, disabled binding, and dialog recipes semantically", () => {
  const disabled = signal(false);
  const button = new Button("Run")
    .type("submit")
    .bindDisabled(disabled)
    .dialog({ primary: true, mobile: true });

  expect(button.state.control.buttonType).toBe("submit");
  expect(button.isDisabled()).toBe(false);
  expect(button.state.layout).toMatchObject({
    minWidth: { unit: "px", value: 0 },
    minHeight: { unit: "px", value: 48 },
    grow: 1,
    shrink: 1,
  });
  expect(button.state.paint.background).toEqual({ token: "accent", opacity: 0.18 });

  disabled.set(true);
  expect(button.isDisabled()).toBe(true);
});

test("Button click callbacks retain legacy-compatible coordinates and event control", () => {
  const renderer = new RecordingRenderer();
  const samples: Array<{ x: number; y: number; left: number; bottom: number; shift: boolean }> = [];
  const button = new Button("Open").onClick((event) => {
    samples.push({
      x: event.x,
      y: event.y,
      left: event.left,
      bottom: event.bottom,
      shift: event.shift,
    });
    event.consume();
  });
  const mounted = button.mount(renderer, "root");

  const response = renderer.emit({
    type: "press",
    id: button.id,
    button: 0,
    clientX: 15,
    clientY: 25,
    clickCount: 1,
    bounds,
    modifiers,
  });

  expect(samples).toEqual([{ x: 15, y: 25, left: 10, bottom: 50, shift: true }]);
  expect(response).toEqual({ type: "consume" });
  mounted.dispose();
});

test("Button accepts content-sized width and auto right margin without raw CSS", () => {
  const button = new Button("Browse…").w("fit-content").mR("auto");

  expect(button.state.layout.width).toEqual({ unit: "content" });
  expect(button.state.layout.marginRight).toEqual({ unit: "auto" });
});

test("Button preserves calculated flex bases as typed layout state", () => {
  expect(() => new Button("Toggle").flex("1 1 calc(50% - 3px)")).toThrow(
    "unsupported retained length",
  );
  const button = new Button("Toggle").layout({
    grow: 1,
    shrink: 1,
    basis: calculatedLength(percent(50), "subtract", px(3)),
  });

  expect(button.state.layout).toMatchObject({
    grow: 1,
    shrink: 1,
    basis: {
      unit: "calculation",
      left: { unit: "percent", value: 50 },
      operator: "subtract",
      right: { unit: "px", value: 3 },
    },
  });
});

test("Widget hideScrollbar uses the typed hidden scrollbar paint state", () => {
  const button = new Button("Scroll").hideScrollbar();

  expect(button.state.paint.scrollbar).toBe("none");
});
