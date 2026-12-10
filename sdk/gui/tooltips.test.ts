import { Button } from "./internal/widgets/button.ts";
import { Text } from "./internal/widgets/text.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { expect, test } from "bun:test";
import { Box } from "./internal/widgets/box.ts";
import { dismissTooltip, tooltipPlacement } from "./internal/tooltips.ts";
import { recordingEnvironment } from "./test-environment.ts";
import type { WidgetEvent } from "../platform/renderer/types.ts";

const bounds = { left: 10, top: 10, right: 90, bottom: 30, width: 80, height: 20 };
const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
function pointer(
  id: number,
  phase: Extract<WidgetEvent, { type: "pointer" }>["phase"],
): WidgetEvent {
  return {
    type: "pointer",
    id,
    phase,
    pointerId: 1,
    pointerType: "mouse",
    primary: true,
    button: 0,
    buttons: 0,
    clientX: 20,
    clientY: 20,
    movementX: 0,
    movementY: 0,
    pressure: 0,
    bounds,
    modifiers,
  };
}
test("tooltips wait 350 ms, use a passive surface, and retire on press, mutation and detach", () => {
  const { environment, renderer, scheduler } = recordingEnvironment();
  const target = new Box().tooltip("Hint");
  const root = new Box().child(target);
  const original = renderer.command.bind(renderer);
  renderer.command = (tree, command) =>
    command.type === "measure" ? { type: "rect", rect: bounds } : original(tree, command);
  environment.mount(root);
  const tree = renderer.mounts[0];
  tree.events(pointer(target.id, "enter"));
  scheduler.advance(349);
  expect(environment.mountedRoots).toBe(1);
  scheduler.advance(1);
  expect(environment.mountedRoots).toBe(2);
  expect(renderer.mounts[1].root.state.semantics.role).toBe("tooltip");
  expect(renderer.mounts[1].root.state.paint.pointerEvents).toBe("none");
  tree.events(pointer(root.id, "down"));
  expect(environment.mountedRoots).toBe(1);
  tree.events(pointer(target.id, "enter"));
  target.tooltip("Changed");
  scheduler.advance(350);
  expect(environment.mountedRoots).toBe(1);
  tree.events(pointer(target.id, "enter"));
  scheduler.advance(350);
  root.remove(target);
  expect(environment.mountedRoots).toBe(1);
  scheduler.advance(1000);
  environment.dispose();
});

test("touch/coarse pointers and leaves cancel tooltip display, independently per environment", () => {
  const host = recordingEnvironment();
  const target = new Box().tooltip("Hint");
  host.environment.mount(target);
  const tree = host.renderer.mounts[0];
  tree.events({ ...pointer(target.id, "enter"), pointerType: "touch" } as WidgetEvent);
  host.scheduler.advance(350);
  expect(host.environment.mountedRoots).toBe(1);
  tree.events(pointer(target.id, "enter"));
  tree.events(pointer(target.id, "leave"));
  host.scheduler.advance(350);
  expect(host.environment.mountedRoots).toBe(1);
  Object.assign(host.environment.services, { pointer: { read: () => null, coarse: () => true } });
  tree.events(pointer(target.id, "enter"));
  host.scheduler.advance(350);
  expect(host.environment.mountedRoots).toBe(1);
  host.environment.dispose();
});

test("tooltip geometry flips at the top and clamps both screen edges", () => {
  expect(tooltipPlacement(bounds, bounds, { width: 100, height: 100 })).toEqual({
    left: 10,
    top: 36,
  });
  expect(
    tooltipPlacement({ ...bounds, left: 90, top: 90, bottom: 110 }, bounds, {
      width: 100,
      height: 100,
    }),
  ).toEqual({ left: 16, top: 64 });
  expect(tooltipPlacement({ ...bounds, left: -20 }, bounds, { width: 100, height: 100 }).left).toBe(
    4,
  );
});

test("tooltip semantics name icon-only controls and preserve authored names and captions", () => {
  const { environment, renderer } = recordingEnvironment();
  const button = new Button().icon("trash").tooltip("Delete");
  environment.mount(button);
  const semantics = () => widgetKernel(button).snapshot().state.semantics;
  expect(semantics()).toMatchObject({ label: "Delete", description: "Delete" });
  button.tooltip("Delete message").flush();
  expect(
    renderer.batches
      .flat()
      .filter((p) => p.type === "semantics")
      .at(-1)?.changes,
  ).toMatchObject({ label: "Delete message", description: "Delete message" });
  button.ariaLabel("Remove selected messages").tooltip("Delete (Del)");
  expect(semantics()).toMatchObject({
    label: "Remove selected messages",
    description: "Delete (Del)",
  });
  button.ariaLabel("");
  widgetKernel(button).semantics({ description: "Explicit description" });
  const caption = new Text("Remove");
  button.child(caption).flush();
  expect(semantics().label).toBeUndefined();
  expect(semantics().description).toBe("Explicit description");
  button.remove(caption);
  expect(semantics().label).toBe("Delete (Del)");
  button.tooltip("").flush();
  expect(semantics().label).toBeUndefined();
  expect(semantics().description).toBe("Explicit description");
  const generation = widgetKernel(button).beginContentGeneration();
  button.tooltip("Temporary hint").flush();
  generation();
  button.flush();
  expect(
    renderer.batches
      .flat()
      .filter((p) => p.type === "semantics")
      .at(-1)?.changes,
  ).toMatchObject({ label: undefined, description: "Explicit description" });
  environment.dispose();
});

test("disabled controls still explain themselves, but hidden and inert trees do not show hints", () => {
  const { environment, renderer, scheduler } = recordingEnvironment();
  const button = new Button().enabled(false).tooltip("Reply");
  const root = new Box().child(button);
  const original = renderer.command.bind(renderer);
  renderer.command = (tree, command) =>
    command.type === "measure" ? { type: "rect", rect: bounds } : original(tree, command);
  environment.mount(root);
  const tree = renderer.mounts[0];
  tree.events(pointer(button.id, "enter"));
  scheduler.advance(350);
  expect(environment.mountedRoots).toBe(2);
  root.inert();
  expect(environment.mountedRoots).toBe(1);
  tree.events(pointer(button.id, "enter"));
  scheduler.advance(350);
  expect(environment.mountedRoots).toBe(1);
  root.inert(false).visible(false);
  tree.events(pointer(button.id, "enter"));
  scheduler.advance(350);
  expect(environment.mountedRoots).toBe(1);
  environment.dispose();
});

test("dismissTooltip hides an active tooltip and cancels a pending hover timer", () => {
  const { environment, renderer, scheduler } = recordingEnvironment();
  const target = new Box().tooltip("Linux");
  const original = renderer.command.bind(renderer);
  renderer.command = (tree, command) =>
    command.type === "measure" ? { type: "rect", rect: bounds } : original(tree, command);
  environment.mount(target);
  const tree = renderer.mounts[0];
  tree.events(pointer(target.id, "enter"));
  scheduler.advance(350);
  expect(environment.mountedRoots).toBe(2);
  dismissTooltip(environment);
  expect(environment.mountedRoots).toBe(1);
  tree.events(pointer(target.id, "enter"));
  dismissTooltip(environment);
  scheduler.advance(350);
  expect(environment.mountedRoots).toBe(1);
  environment.dispose();
});
