import { expect, test } from "bun:test";
import { bindBrowserInput } from "./browser-input.ts";
import { screenPointerAdapter } from "../../../system/screen/internal/pointer.ts";
import {
  onAwarenessActivity,
  onIdleResetActivity,
  onScreensaverPointerActivity,
  onDesktopPointer,
  desktopPointerActionService,
} from "../../input.ts";

test("browser awareness preserves pointerdown, keydown, wheel and touchstart activity", () => {
  // An EventTarget is enough to exercise the adapter's actual listener wiring.
  const view = new EventTarget();
  const document = Object.assign(new EventTarget(), { defaultView: view }) as unknown as Document;
  const previousElement = globalThis.Element;
  globalThis.Element = class extends EventTarget {} as typeof Element;
  const releaseHost = bindBrowserInput(document);
  let awareness = 0;
  let idle = 0;
  let wake = 0;
  const phases: string[] = [];
  const stops = [
    onAwarenessActivity(() => awareness++),
    onIdleResetActivity(() => idle++),
    onScreensaverPointerActivity({ onMove() {}, onPress: () => wake++ }),
    onDesktopPointer((sample) => phases.push(sample.phase)),
  ];
  try {
    for (const [type, aware, reset, press] of [
      ["pointerdown", 1, 1, 1],
      ["keydown", 1, 1, 0],
      ["wheel", 1, 1, 1],
      ["touchstart", 1, 1, 1],
      ["pointermove", 0, 1, 0],
      ["pointerup", 0, 0, 0],
      ["pointercancel", 0, 0, 0],
      ["keyup", 0, 0, 0],
      ["touchmove", 0, 0, 0],
      ["touchend", 0, 0, 0],
      ["blur", 0, 0, 0],
    ] as const) {
      awareness = idle = wake = 0;
      view.dispatchEvent(new Event(type));
      expect({ type, awareness, idle, wake }).toEqual({
        type,
        awareness: aware,
        idle: reset,
        wake: press,
      });
    }
    expect(phases).toEqual(["down", "move", "up", "cancel"]);
    for (const stop of stops) stop();
    view.dispatchEvent(new Event("touchstart"));
    expect([awareness, idle, wake]).toEqual([0, 0, 0]);
  } finally {
    for (const stop of stops) stop();
    releaseHost();
    globalThis.Element = previousElement;
  }
});

test("pointer actions prevent host defaults before later listeners", () => {
  const view = new EventTarget();
  const document = Object.assign(new EventTarget(), { defaultView: view }) as unknown as Document;
  const previousElement = globalThis.Element;
  globalThis.Element = class extends EventTarget {} as typeof Element;
  const releaseHost = bindBrowserInput(document);
  const off = desktopPointerActionService().subscribe(() => "prevent-default");
  try {
    const event = new Event("pointermove", { cancelable: true });
    let preventedAtLaterListener = false;
    view.addEventListener("pointermove", (later) => {
      preventedAtLaterListener = later.defaultPrevented;
    });
    view.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    expect(preventedAtLaterListener).toBe(true);
  } finally {
    off();
    releaseHost();
    globalThis.Element = previousElement;
  }
});

test("screen feed reports actual clicks and document leave, consuming clicks at capture", () => {
  const view = new EventTarget();
  const document = new EventTarget() as unknown as Document;
  Object.defineProperty(document, "defaultView", { value: view });
  const previousElement = globalThis.Element;
  globalThis.Element = class extends EventTarget {} as typeof Element;
  const releaseHost = bindBrowserInput(document);
  const phases: string[] = [];
  const off = onDesktopPointer(
    screenPointerAdapter(
      (sample) => {
        phases.push(sample.phase);
        if (sample.phase === "click") return "consume";
      },
      () => {
        throw new Error("action feed must not schedule a frame");
      },
      true,
    ),
  );
  try {
    const click = new Event("click", { cancelable: true });
    view.dispatchEvent(click);
    document.dispatchEvent(new Event("mouseleave"));
    expect(phases).toEqual(["click", "leave"]);
    expect(click.defaultPrevented).toBe(true);
  } finally {
    off();
    releaseHost();
    globalThis.Element = previousElement;
  }
});

test("mouse-family actions observe compatibility mouse events without duplicate pointer events", () => {
  const view = new EventTarget();
  const document = Object.assign(new EventTarget(), { defaultView: view }) as unknown as Document;
  const previousElement = globalThis.Element;
  globalThis.Element = class extends EventTarget {} as typeof Element;
  const releaseHost = bindBrowserInput(document);
  const phases: string[] = [];
  const off = onDesktopPointer((sample) => {
    phases.push(sample.phase);
    return "prevent-default";
  }, "mouse");
  try {
    const pointer = new Event("pointermove", { cancelable: true });
    const mouse = new Event("mousemove", { cancelable: true });
    view.dispatchEvent(pointer);
    view.dispatchEvent(mouse);
    expect(phases).toEqual(["move"]);
    expect(pointer.defaultPrevented).toBe(false);
    expect(mouse.defaultPrevented).toBe(true);
  } finally {
    off();
    releaseHost();
    globalThis.Element = previousElement;
  }
});
