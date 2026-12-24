import { fixturePromise } from "../../std/testing/promise.ts";
import { expect, test } from "bun:test";
import { RecordingRenderer } from "../widget-kernel.ts";
import { UiEnvironment } from "../../platform/ui-environment.ts";
import { ManualUiScheduler } from "../../platform/ui-scheduler.ts";
import { UiKeyboard } from "../../platform/ui-keyboard.ts";
import { themePalette } from "../../platform/theme-palette.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { inputRoutingScopeFor } from "./input-routing-scope.ts";
import { captureFocus, focusOutside, restoreFocus } from "./focus-restore.ts";
import { Box } from "./widgets/box.ts";
import { Input } from "./widgets/input.ts";

function environment() {
  const renderer = new RecordingRenderer({
    keyboardDelivery: "direct",
    tabExecutor: "shared",
    buttonExecutor: { pointer: "shared", key: "shared", programmatic: "shared" },
    checkExecutor: {
      checkbox: { pointer: "shared", key: "shared", programmatic: "shared" },
      radio: { pointer: "shared", key: "shared", programmatic: "shared", arrows: "shared" },
    },
    sliderExecutor: { pointer: "shared", key: "shared" },
    editingExecutor: "shared",
    scrollExecutor: { wheel: "shared", key: "shared", reveal: "shared" },
  });
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  const env = new UiEnvironment(
    {
      geometry: { read: () => ({ width: 320, height: 240, scale: 1 }), subscribe: () => () => {} },
      preferences: {
        read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      scheduler,
      keyboard,
      assets: {
        read: () => {
          return fixturePromise(() => {
            throw new Error("No assets");
          });
        },
      },
      fonts: { ready: async () => {} },
      links: { open: () => {} },
    },
    (root, owner, options) => widgetKernel(root).mount(renderer, "recording", owner, options),
    () => {
      scheduler.dispose();
      keyboard.dispose();
    },
  );
  return { env, renderer };
}

test("a captured focus owner is focused again through its renderer", () => {
  const { env, renderer } = environment();
  const first = new Input();
  const second = new Input();
  const mounted = env.mount(new Box().children([first, second]));
  const inputs = renderer.mounts[0].inputs;
  const focused = () => inputRoutingScopeFor(env).focus.current()?.id ?? null;

  inputs.observeFocus({ id: first.id, focused: true });
  const token = captureFocus(env);
  expect(token).not.toBeNull();

  // A takeover moves focus away.
  inputs.observeFocus({ id: first.id, focused: false });
  inputs.observeFocus({ id: second.id, focused: true });
  expect(focused()).toBe(second.id);

  const before = renderer.focusRequests.length;
  restoreFocus(token);
  expect(renderer.focusRequests.slice(before).map((request) => request.id)).toEqual([first.id]);
  // The renderer applies the physical focus and reports it back.
  inputs.observeFocus({ id: second.id, focused: false });
  inputs.observeFocus({ id: first.id, focused: true });
  expect(focused()).toBe(first.id);

  // A token restores once; nothing is held afterwards.
  restoreFocus(token);
  expect(renderer.focusRequests.length).toBe(before + 1);
  mounted.dispose();
  env.dispose();
});

test("nothing is captured when no widget holds focus, and a gone owner is skipped", () => {
  const { env, renderer } = environment();
  const field = new Input();
  const mounted = env.mount(new Box().children([field]));
  expect(captureFocus(env)).toBeNull();
  renderer.mounts[0].inputs.observeFocus({ id: field.id, focused: true });
  const token = captureFocus(env);
  mounted.dispose();
  const before = renderer.focusRequests.length;
  expect(() => {
    restoreFocus(token);
  }).not.toThrow();
  expect(renderer.focusRequests.length).toBe(before);
  env.dispose();
});

test("the focus is outside a widget only when another one outside it has it", () => {
  const { env, renderer } = environment();
  const inner = new Input();
  const other = new Input();
  const box = new Box().children([new Box().children([inner])]);
  const mounted = env.mount(new Box().children([box, other]));
  const inputs = renderer.mounts[0].inputs;
  expect(focusOutside(env, box)).toBe(false);
  inputs.observeFocus({ id: inner.id, focused: true });
  expect(focusOutside(env, box)).toBe(false);
  inputs.observeFocus({ id: inner.id, focused: false });
  inputs.observeFocus({ id: other.id, focused: true });
  expect(focusOutside(env, box)).toBe(true);
  mounted.dispose();
  env.dispose();
});
