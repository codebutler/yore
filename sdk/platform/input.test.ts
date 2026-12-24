import { expect, test } from "bun:test";
import {
  bindInputObservers,
  programPointerActionService,
  onUserActivity,
  onIdleResetActivity,
  onAwarenessActivity,
  onGlobalKeys,
  onWindowBlur,
  onGlobalPointerPosition,
  onScreensaverPointerActivity,
  onContextMenuShield,
  onDesktopRightClick,
  onDesktopPointer,
  desktopPointerActionService,
  onDesktopContextRequest,
  type RawInputSample,
  type KeySample,
} from "./input.ts";

test("one physical stream derives activity, awareness, saver motion and position", () => {
  let emit!: (sample: RawInputSample) => void;
  const unbind = bindInputObservers({
    onInput(fn) {
      emit = fn;
      return () => {};
    },
    isAppInputCaptured: () => false,
  });
  const calls: string[] = [];
  const stops = [
    onUserActivity(() => calls.push("user")),
    onIdleResetActivity(() => calls.push("idle")),
    onAwarenessActivity(() => calls.push("aware")),
    onGlobalKeys((key) => calls.push(key.kind)),
    onWindowBlur(() => calls.push("blur")),
    onGlobalPointerPosition(({ x, y }) => calls.push(`${String(x)},${String(y)}`)),
    onScreensaverPointerActivity({
      onMove: (x, y) => calls.push(`move:${String(x)},${String(y)}`),
      onPress: () => calls.push("press"),
    }),
  ];
  const pointer = {
    button: 0,
    buttons: 1,
    x: 4,
    y: 7,
    overChrome: true,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
  };
  const key: KeySample = {
    ...pointer,
    kind: "down",
    key: "a",
    code: "KeyA",
    keyCode: 65,
    location: 0,
    repeat: false,
    composing: false,
    inText: true,
    preventDefault() {},
    consume() {},
  };
  const check = (input: RawInputSample, expected: string[]) => {
    calls.length = 0;
    emit(input);
    expect(calls).toEqual(expected);
  };
  try {
    check({ type: "pointer", sample: { ...pointer, phase: "move" }, movementX: 2, movementY: -3 }, [
      "user",
      "idle",
      "4,7",
      "move:2,-3",
    ]);
    check({ type: "pointer", sample: { ...pointer, phase: "down" }, movementX: 0, movementY: 0 }, [
      "idle",
      "aware",
      "4,7",
      "press",
    ]);
    check({ type: "pointer", sample: { ...pointer, phase: "up" }, movementX: 0, movementY: 0 }, []);
    check({ type: "wheel" }, ["idle", "aware", "press"]);
    check({ type: "touch-start" }, ["idle", "aware", "press"]);
    check({ type: "key", sample: key }, ["user", "idle", "aware", "down"]);
    check({ type: "key", sample: { ...key, kind: "up" } }, ["up"]);
    check({ type: "blur" }, ["blur"]);
  } finally {
    for (const stop of stops) stop();
    unbind();
  }
});

test("desktop pointer disposition reaches the host before later observers", () => {
  let emit!: (sample: RawInputSample) => void;
  const unbind = bindInputObservers({
    onInput(fn) {
      emit = fn;
      return () => {};
    },
    isAppInputCaptured: () => false,
  });
  const calls: string[] = [];
  const first = desktopPointerActionService().subscribe(() => "prevent-default");
  const second = onDesktopPointer(() => "consume");
  const after = onDesktopPointer(() => {
    calls.push("later");
  });
  try {
    emit({
      type: "pointer",
      movementX: 0,
      movementY: 0,
      sample: {
        phase: "up",
        button: 0,
        buttons: 0,
        x: 1,
        y: 2,
        overChrome: false,
        shift: false,
        ctrl: false,
        alt: false,
        meta: false,
      },
      preventDefault: () => calls.push("prevent"),
      consume: () => calls.push("consume"),
    });
    expect(calls).toEqual(["prevent", "consume", "later"]);
  } finally {
    first();
    second();
    after();
    unbind();
  }
});

test("native pointer actions use the physical pointer stream for mouse-family gestures", () => {
  let emit!: (sample: RawInputSample) => void;
  const unbind = bindInputObservers({
    onInput(fn) {
      emit = fn;
      return () => {};
    },
    isAppInputCaptured: () => false,
  });
  const calls: string[] = [];
  const off = desktopPointerActionService().subscribe((sample) => {
    calls.push(sample.phase);
    return "prevent-default";
  }, "mouse");
  try {
    emit({
      type: "pointer",
      movementX: 0,
      movementY: 0,
      sample: {
        phase: "up",
        button: 0,
        buttons: 0,
        x: 4,
        y: 5,
        overChrome: false,
        shift: false,
        ctrl: false,
        alt: false,
        meta: false,
      },
      preventDefault: () => calls.push("prevent"),
    });
    expect(calls).toEqual(["up", "prevent"]);
  } finally {
    off();
    unbind();
  }
});

test("context shield blocks only context menus; wallpaper ownership precedes desktop menu", () => {
  let emit!: (sample: RawInputSample) => void;
  const unbind = bindInputObservers({
    onInput(fn) {
      emit = fn;
      return () => {};
    },
    isAppInputCaptured: () => false,
  });
  const calls: string[] = [];
  let blocked = true;
  const stops = [
    onContextMenuShield(() => blocked),
    onDesktopContextRequest(() => calls.push("menu")),
    onIdleResetActivity(() => calls.push("idle")),
  ];
  const context: RawInputSample = {
    type: "contextmenu",
    background: true,
    sample: { x: 10, y: 20, shift: false, alt: false, ctrl: false, meta: false },
    consume() {
      calls.push("consume");
    },
  };
  try {
    emit(context);
    emit({ type: "wheel" });
    expect(calls).toEqual(["consume", "idle"]);
    calls.length = 0;
    blocked = false;
    const offWallpaper = onDesktopRightClick(() => calls.push("wallpaper"));
    emit(context);
    offWallpaper();
    emit(context);
    expect(calls).toEqual(["consume", "wallpaper", "consume", "menu"]);
  } finally {
    for (const stop of stops) stop();
    unbind();
  }
});

test("conditional wallpaper context action leaves masked desktop menu intact", () => {
  let emit!: (sample: RawInputSample) => void;
  const unbind = bindInputObservers({
    onInput(fn) {
      emit = fn;
      return () => {};
    },
    isAppInputCaptured: () => false,
  });
  const calls: string[] = [];
  let masked = true;
  const offAction = desktopPointerActionService().contextMenu(() => {
    calls.push("wallpaper");
    if (!masked) return "consume";
  });
  const offMenu = onDesktopContextRequest(() => calls.push("desktop"));
  const input: RawInputSample = {
    type: "contextmenu",
    background: true,
    sample: { x: 1, y: 2, shift: false, ctrl: false, alt: false, meta: false },
    consume: () => calls.push("consume"),
  };
  try {
    emit(input);
    masked = false;
    emit(input);
    expect(calls).toEqual(["wallpaper", "consume", "desktop", "wallpaper", "consume"]);
  } finally {
    offAction();
    offMenu();
    unbind();
  }
});

test("failed host acquisition rolls back and an old disposer cannot retire a replacement", () => {
  expect(() =>
    bindInputObservers({
      onInput() {
        throw new Error("input unavailable");
      },
      isAppInputCaptured: () => false,
    }),
  ).toThrow("input unavailable");
  let subscriptions = 0;
  const host = {
    onInput() {
      subscriptions++;
      return () => {
        subscriptions--;
      };
    },
    isAppInputCaptured: () => false,
  };
  const first = bindInputObservers(host);
  expect(subscriptions).toBe(1);
  first();
  const second = bindInputObservers(host);
  first();
  expect(subscriptions).toBe(1);
  second();
  expect(subscriptions).toBe(0);
});

test("a program hears its own windows' pointer until it is told of the desktop's", () => {
  const heard: number[] = [];
  const sample = (x: number): RawInputSample => ({
    type: "pointer",
    movementX: 0,
    movementY: 0,
    sample: {
      phase: "move",
      x,
      y: 0,
      button: -1,
      buttons: 1,
      pointerId: 1,
      pointerType: "mouse",
      detail: 0,
      overChrome: false,
      shift: false,
      ctrl: false,
      alt: false,
      meta: false,
    },
  });
  let own = (_: RawInputSample) => {};
  let desktop = (_: RawInputSample) => {};
  const service = programPointerActionService((callback) => {
    own = callback;
    return () => {
      own = () => {};
    };
  });
  const listen = () =>
    service.subscribe(({ x }) => {
      heard.push(x);
      return undefined;
    });

  const alone = listen();
  own(sample(1));
  alone();
  own(sample(2));
  expect(heard).toEqual([1]);

  const unbind = bindInputObservers({
    onInput(callback) {
      desktop = callback;
      return () => {};
    },
    isAppInputCaptured: () => false,
  });
  const told = listen();
  own(sample(3));
  desktop(sample(4));
  expect(heard).toEqual([1, 4]);
  told();
  unbind();
});
