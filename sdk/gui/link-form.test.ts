import { expect, test } from "bun:test";
import { Box } from "./internal/widgets/box.ts";
import { Link } from "./internal/widgets/link.ts";
import { widgetKernel } from "./internal/widget-kernel-access.ts";
import { recordingEnvironment } from "./test-environment.ts";
import type { WidgetEvent } from "../platform/renderer/types.ts";
import type { KeyInput } from "../platform/keyboard.ts";

const bounds = { left: 10, top: 10, right: 90, bottom: 30, width: 80, height: 20 };
const modifiers = { shift: false, alt: false, ctrl: false, meta: false };
const enter: KeyInput = {
  kind: "down",
  key: "Enter",
  code: "Enter",
  keyCode: 13,
  location: 0,
  repeat: false,
  composing: false,
  inText: false,
  ...modifiers,
  preventDefault() {},
  consume() {},
};
function press(id: number): WidgetEvent {
  return {
    type: "press",
    id,
    button: 0,
    clientX: 20,
    clientY: 20,
    clickCount: 1,
    bounds,
    modifiers,
  };
}

test("Link pointer and Enter defaults use the environment once, respecting handlers and disabled ancestry", () => {
  const { environment, renderer, links } = recordingEnvironment();
  const link = new Link("yore:help", "Help");
  const root = new Box().child(link);
  environment.mount(root);
  const tree = renderer.mounts[0];
  tree.inputs.observeFocus({ id: link.id, focused: true });
  tree.events(press(link.id));
  expect(tree.inputs.key(enter).nativeDefault).toBe("suppress");
  tree.inputs.key({ ...enter, kind: "up" });
  tree.inputs.key({ ...enter, composing: true });
  tree.inputs.key({ ...enter, repeat: true });
  expect(links).toEqual(["yore:help", "yore:help"]);
  root.enabled(false);
  tree.events(press(link.id));
  tree.inputs.key(enter);
  expect(links).toHaveLength(2);
  root.enabled(true);
  const intercepted: string[] = [];
  link.onLink((href) => intercepted.push(href));
  tree.events(press(link.id));
  expect(intercepted).toEqual(["yore:help"]);
  expect(links).toHaveLength(2);
  widgetKernel(link).onPressEvent(() => ({ type: "prevent-default" }));
  tree.events(press(link.id));
  expect(intercepted).toHaveLength(1);
  environment.dispose();
});

test("stopping press propagation still runs Link's default, while a removed route does not", () => {
  const { environment, renderer, links } = recordingEnvironment();
  const link = new Link("calc:", "Calculator");
  const root = new Box().child(link);
  let remove = false;
  widgetKernel(root).onPressEvent(() => {
    if (remove) root.remove(link);
    return { type: "stop-propagation" };
  }, "capture");
  environment.mount(root);
  renderer.mounts[0].events(press(link.id));
  expect(links).toEqual(["calc:"]);
  remove = true;
  renderer.mounts[0].events(press(link.id));
  expect(links).toEqual(["calc:"]);
  environment.dispose();
});
