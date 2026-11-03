// A press on bare background (the desktop, a window's empty area) takes the
// keyboard focus off whatever had it, so a window the user left stops
// drawing a caret (a sticky note's blinking after a click on the desktop).
// Anything on the press path that takes or keeps the focus leaves it alone.

import { expect, test } from "bun:test";
import { RecordingRenderer } from "../widget-kernel.ts";
import { UiEnvironment } from "../../platform/ui-environment.ts";
import { ManualUiScheduler } from "../../platform/ui-scheduler.ts";
import { UiKeyboard } from "../../platform/ui-keyboard.ts";
import { themePalette } from "../../platform/theme-palette.ts";
import { widgetKernel } from "./widget-kernel-access.ts";
import { Box } from "./widgets/box.ts";
import { Button } from "./widgets/button.ts";
import { Input } from "./widgets/input.ts";

function environment() {
  const renderer = new RecordingRenderer();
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
        read: async () => {
          throw new Error("No assets");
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

let press = 0;
const down = (inputs: RecordingRenderer["mounts"][number]["inputs"], targets: number[]) =>
  inputs.pointerDown({ press: ++press, clientX: 1, clientY: 1, targetWidgets: targets });

function setup() {
  const { env, renderer } = environment();
  const field = new Input();
  const window = env.mount(new Box().child(field));
  const spot = new Box();
  const button = new Button("Go");
  const stop = new Box().focusStop();
  const desktopRoot = new Box().child(spot).child(button).child(stop);
  const desktop = env.mount(desktopRoot);
  const [windowInputs, desktopInputs] = [renderer.mounts[0]!.inputs, renderer.mounts[1]!.inputs];
  windowInputs.observeFocus({ id: field.id, focused: true });
  const releases = () =>
    renderer.focusRequests.filter((r) => r.id === null && r.releaseId === field.id).length;
  return { field, spot, button, stop, desktopRoot, desktopInputs, releases, window, desktop };
}

test("a press on bare background in another root releases the focus", () => {
  const t = setup();
  down(t.desktopInputs, [t.spot.id, t.desktopRoot.id]);
  expect(t.releases()).toBe(1);
  t.window.dispose();
  t.desktop.dispose();
});

test("a press on a button or a focus stop keeps it for them", () => {
  const t = setup();
  down(t.desktopInputs, [t.button.id, t.desktopRoot.id]);
  down(t.desktopInputs, [t.stop.id, t.desktopRoot.id]);
  expect(t.releases()).toBe(0);
  t.window.dispose();
  t.desktop.dispose();
});

test("a press with no widget under it, or reported to a root it missed, changes nothing", () => {
  const t = setup();
  down(t.desktopInputs, []);
  // The DOM reports one press to every root; the field's root hears a press
  // on the desktop's widgets and leaves it to the desktop.
  down(t.desktopInputs, [t.field.id]);
  expect(t.releases()).toBe(0);
  t.window.dispose();
  t.desktop.dispose();
});
