// The tray icons of what the user set, each only while it has something to
// say: that nobody may disturb, which layout the keyboard types by, and that a
// program hears or sees.
import { Color, Menu } from "../../../sdk/gui/toolkit.ts";
import { systemSoundHost } from "../../../sdk/platform/system-sound.ts";
import { openApp } from "../../../sdk/system/apps.ts";
import {
  keyboardInUse,
  onKeyboardInUseChange,
  useLayout,
  type KeyboardInUse,
} from "../../../sdk/system/input.ts";
import {
  noticeSettings,
  onNoticeSettingsChange,
  setNoticeSettings,
} from "../../../sdk/system/notices.ts";
import { plainName } from "../../../sdk/std/plain-name.ts";
import { signal, type ReadSignal } from "../../../sdk/std/signal.ts";
import { keepTrayIcon } from "./tray-icon.ts";

/** The menu's last row, apart from the others: the panel. */
const withSettings = (menu: Menu, label: string, app: string) =>
  menu
    .add(new Menu().separator())
    .add(new Menu(`${label} Settings…`).onClick(() => void openApp(app)));

function kept<T>(
  ended: AbortSignal,
  read: () => T,
  listen: (fn: () => void) => () => void,
): ReadSignal<T> {
  const now = signal(read());
  const stop = listen(() => {
    now.set(read());
  });
  ended.addEventListener("abort", stop, { once: true });
  return now;
}

/** A bell with a line through it, while Do Not Disturb is on. */
export function showQuiet(ended: AbortSignal): void {
  const quiet = kept(ended, () => noticeSettings().quiet, onNoticeSettingsChange);
  keepTrayIcon("system-quiet", ended, () =>
    quiet.get()
      ? {
          icon: "px-bell-off",
          label: "Do Not Disturb",
          menu: withSettings(
            new Menu().add(
              new Menu("Do Not Disturb")
                .indicator("check")
                .checked(true)
                .onClick(() => {
                  setNoticeSettings({ quiet: false });
                }),
            ),
            "Notification",
            "settings-notifications",
          ),
        }
      : null,
  );
}

/** What stands for a layout in the tray: `DE`; two of one country's are told
 *  apart by a number, as `US2`. */
export function layoutLetters({ layouts, active }: KeyboardInUse): string {
  const now = layouts[active]?.layout ?? "";
  const place = layouts.slice(0, active + 1).filter((each) => each.layout === now).length;
  return `${now.slice(0, 2).toUpperCase()}${place > 1 ? String(place) : ""}`;
}

/** The layout in use, where there are several to choose from. */
export function showLayout(ended: AbortSignal): void {
  // A change of any preference may be heard: only one of the keyboard is news.
  const text = kept(ended, () => JSON.stringify(keyboardInUse()), onKeyboardInUseChange);
  keepTrayIcon("system-keyboard", ended, () => {
    text.get();
    const now = keyboardInUse();
    if (!now || now.layouts.length < 2) return null;
    const menu = new Menu();
    now.layouts.forEach((layout, index) => {
      menu.add(
        new Menu(layout.name)
          .indicator("radio")
          .checked(index === now.active)
          .onClick(() => {
            useLayout(layout);
          }),
      );
    });
    return {
      text: layoutLetters(now),
      label: `${now.layouts[now.active]?.name ?? "Keyboard"} keyboard`,
      menu: withSettings(menu, "Keyboard", "settings-keyboard"),
    };
  });
}

/** `Firefox`, `Firefox and Meeting`, `Firefox and 2 more`. */
export function together(names: readonly string[]): string {
  const [first = "", second = "", ...more] = names;
  if (more.length) return `${first} and ${String(more.length + 1)} more`;
  return second ? `${first} and ${second}` : first;
}

/** Programs' names, each once, as the interface shows them. */
const namesOf = (programs: readonly string[]) => [
  ...new Set(programs.map((each) => plainName(each))),
];

const inUse = (names: readonly string[]) =>
  names.reduce((menu, name) => menu.add(new Menu(name).header()), new Menu());

/** A microphone, while a program hears it. */
export function showListening(ended: AbortSignal): void {
  const sound = systemSoundHost();
  if (!sound) return;
  const now = kept(
    ended,
    () => {
      const { listening = [], inputs = [] } = sound.devices() ?? {};
      const heard = new Set(listening.map((each) => each.input));
      return {
        names: namesOf(listening.map((each) => each.program)),
        /** Those of the inputs heard that can be muted. */
        inputs: inputs.filter((each) => heard.has(each.id)),
        // One that is heard and not known may well be open.
        muted: [...heard].every(
          (id) => inputs.find((each) => each.id === id)?.level.muted === true,
        ),
      };
    },
    (fn) => sound.subscribeDevices(fn),
  );
  keepTrayIcon("system-microphone", ended, () => {
    const { names, inputs, muted } = now.get();
    if (!names.length) return null;
    const menu = inUse(names);
    const off = inputs.length > 0 && inputs.every((each) => each.level.muted);
    if (inputs.length)
      menu.add(
        new Menu(inputs.length > 1 ? "Mute Microphones" : "Mute Microphone")
          .indicator("check")
          .checked(off)
          .onClick(() => {
            for (const { id } of inputs) sound.setLevel({ kind: "input", id }, { muted: !off });
          }),
      );
    return {
      icon: muted ? "px-mic-off" : "px-mic",
      label: `${together(names)} ${names.length > 1 ? "use" : "uses"} the microphone${muted ? ", which is muted" : ""}`,
      ...(muted ? {} : { color: Color.warning }),
      menu: withSettings(menu, "Sound", "settings-sound"),
    };
  });
}

/** A camera, while a program uses one. */
export function showWatching(ended: AbortSignal, programs: ReadSignal<readonly string[]>): void {
  keepTrayIcon("system-camera", ended, () => {
    const names = namesOf(programs.get());
    if (!names.length) return null;
    return {
      icon: "px-camera",
      label: `${together(names)} ${names.length > 1 ? "use" : "uses"} the camera`,
      color: Color.warning,
      menu: inUse(names),
    };
  });
}
