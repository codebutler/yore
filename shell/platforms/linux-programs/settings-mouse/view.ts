// How mice and touchpads behave. The desktop has them do it
// (sdk/platform/native/yore-native/src/linux/display/pointing.rs); this shows
// what is chosen.
import { Checkbox, computed, Frame, signal, type Window } from "../../../../sdk/gui/toolkit.ts";
import { mountView, onCleanup, type ViewCx } from "../../../../sdk/gui/view.ts";
import { inputDevicesHost } from "../../../../sdk/platform/input-devices.ts";
import {
  onPointerSettingsChange,
  pointerSettings,
  setPointerSettings,
  type PointerSettings,
} from "../../../../sdk/system/input.ts";
import { note, range, rows } from "../panel-parts.ts";

export function buildMouseView(win: Window): { dispose(): void } {
  const { dispose } = mountView(win, mouseView);
  return { dispose };
}

function mouseView(cx: ViewCx): { root: Window } {
  const settings = signal(pointerSettings());
  const change = (what: Partial<PointerSettings>) => {
    setPointerSettings(what);
    settings.set(pointerSettings());
  };
  onCleanup(
    onPointerSettingsChange(() => {
      settings.set(pointerSettings());
    }),
  );
  const devices = inputDevicesHost();
  const touch = signal(false);
  const look = () => {
    touch.set(devices?.read().some((each) => each.kind === "touchpad") === true);
  };
  if (devices) onCleanup(devices.subscribe(look));
  look();

  const speed = (of: "mouse" | "touchpad") =>
    range({
      label: "Pointer speed",
      from: "Slow",
      to: "Fast",
      min: -1,
      max: 1,
      step: 0.1,
      value: computed(() => settings.get()[of].speed),
      // Felt while the slider is moved, which the pointer itself does.
      change: (value) => {
        change({ [of]: { ...settings.get()[of], speed: value } });
      },
    });
  const natural = (of: "mouse" | "touchpad", label: string) =>
    new Checkbox(label).bindChecked(computed(() => settings.get()[of].natural)).onChange((on) => {
      change({ [of]: { ...settings.get()[of], natural: on } });
    });
  const choice = (key: "leftHanded" | "tap" | "pauseWhileTyping", label: string) =>
    new Checkbox(label).bindChecked(computed(() => settings.get()[key])).onChange((on) => {
      change({ [key]: on });
    });

  return {
    root: cx.window
      .title("Mouse & Touchpad")
      .flexCol()
      .gap(12)
      .p(12)
      .child(
        new Frame()
          .section("mouse", "Mouse")
          .child(
            rows(
              speed("mouse"),
              natural("mouse", "Natural scrolling: the wheel pushes the page"),
              choice("leftHanded", "Left-handed: the right button is the main one"),
            ),
          ),
      )
      .child(
        new Frame()
          .section("square-cursor", "Touchpad")
          .bindVisible(touch)
          .child(
            rows(
              speed("touchpad"),
              natural("touchpad", "Natural scrolling: the page follows the fingers"),
              choice("tap", "A tap clicks"),
              choice("pauseWhileTyping", "Pause it while a key is typed"),
              note("Two fingers scroll, and a tap with two is a right click."),
            ),
          ),
      ),
  };
}
