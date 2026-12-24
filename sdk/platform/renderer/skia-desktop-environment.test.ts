import { TestWidgetNode } from "../../gui/internal/test-widget-node.ts";
import { fixturePromise } from "../../std/testing/promise.ts";
import { required as requireFixture } from "../../std/testing/required.ts";
import { registerWindowSystemAdapter } from "../../gui/internal/window-system-adapters.ts";
import { windowSystemDouble } from "../../gui/internal/testing/window-system-double.ts";
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { createSemanticGroupScope } from "../../gui/internal/semantic-group-scope.ts";
import { recordingEnvironment } from "../../gui/test-environment.ts";
import { widgetKernel } from "../../gui/internal/widget-kernel-access.ts";
import { Box } from "../../gui/internal/widgets/box.ts";
import { rgbColor } from "../../gui/internal/widgets/widget.ts";
import { Button } from "../../gui/internal/widgets/button.ts";
import { Checkbox } from "../../gui/internal/widgets/checkbox.ts";
import { Slider } from "../../gui/internal/widgets/slider.ts";
import { Progress } from "../../gui/internal/widgets/progress.ts";
import { Text } from "../../gui/internal/widgets/text.ts";
import { Window } from "../../gui/internal/widgets/window.ts";
import { DesktopWindowSystem } from "../../system/windows/internal/desktop-window-system.ts";
import type { WindowFrameProjectionState } from "./window-frame-contract.ts";
import type { KeyInput, KeyboardRegistrationPort } from "../keyboard.ts";
import { UiKeyboard } from "../ui-keyboard.ts";
import type { UiEnvironmentServices } from "../ui-environment.ts";
import { ManualUiScheduler } from "../ui-scheduler.ts";
import { Z_LAYERS } from "../z-bands.ts";
import { themePalette } from "../theme-palette.ts";
import {
  createSkiaDesktopEnvironment,
  type SkiaDesktopEnvironmentOptions,
} from "./skia-desktop-environment.ts";
import { SkiaText } from "./skia-text.ts";
import { skiaFrameProfiler } from "./skia-performance.ts";
import { FULL_DAMAGE, isEmpty, type OutputDamage } from "./output-damage.ts";
import {
  bindOutputDamageSwitch,
  resetOutputDamageDebug,
  setOutputDamageDebug,
  type OutputDamageFrame,
} from "./output-damage-debug.ts";
import type { SurfaceFrame } from "./skia-renderer.ts";
import { bindStorageHost, type KeyValueStorage, type StorageChange } from "../storage-host.ts";
import { desktopEffects } from "./desktop-effects.ts";
import { configureCoreMonoSize } from "../font-assets.ts";

const kit = await init({
  locateFile: (name) =>
    fileURLToPath(new URL(`../../../vendor/canvaskit/${name}`, import.meta.url)),
});

function serviceFixture(
  options: {
    readonly width?: number;
    readonly height?: number;
    readonly scale?: number;
    readonly surfacePixelWidth?: number;
    readonly surfacePixelHeight?: number;
    readonly reducedMotion?: boolean;
    readonly preferencesRead?: () => void;
    readonly preferencesSubscribe?: () => void;
    readonly fontReady?: (roles: readonly ("ui" | "mono" | "display")[]) => Promise<void>;
  } = {},
) {
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  let keyboardRegistrations = 0;
  let keyboardRegistrationDisposals = 0;
  const keyboardServices: KeyboardRegistrationPort = {
    push: keyboard.push,
    pushRoute: (name, factory, registrationOptions) => {
      keyboardRegistrations++;
      const dispose = keyboard.pushRoute(name, factory, registrationOptions);
      let disposed = false;
      return () => {
        if (disposed) return;
        disposed = true;
        keyboardRegistrationDisposals++;
        dispose();
      };
    },
  };
  const services: Omit<UiEnvironmentServices, "geometry"> = {
    preferences: {
      read: () => {
        options.preferencesRead?.();
        return {
          palette: themePalette("light"),
          colorScheme: "light" as const,
          reducedMotion: options.reducedMotion ?? true,
        };
      },
      subscribe: () => {
        options.preferencesSubscribe?.();
        return () => {};
      },
    },
    scheduler,
    keyboard: keyboardServices,
    assets: { read: () => fixturePromise(() => new Uint8Array()) },
    fonts: { ready: options.fontReady ?? (async () => {}) },
  };
  return {
    services,
    scheduler,
    keyboard,
    keyboardRegistrationCount: () => keyboardRegistrations,
    keyboardRegistrationDisposalCount: () => keyboardRegistrationDisposals,
  };
}

function key(
  kind: "down" | "up",
  value: string,
  code: string,
  options: Partial<Pick<KeyInput, "repeat" | "inText" | "inLocalControl">> = {},
): KeyInput {
  return {
    kind,
    key: value,
    code,
    keyCode: 0,
    location: 0,
    repeat: options.repeat ?? false,
    shift: false,
    alt: false,
    ctrl: false,
    meta: false,
    inText: options.inText ?? false,
    inLocalControl: options.inLocalControl,
    composing: false,
    preventDefault() {},
    stopPropagation() {},
    consume() {},
  };
}

const uiFace = new Uint8Array(readFileSync(new URL("../../../fonts/gf-22.woff2", import.meta.url)))
  .buffer;

async function hostFixture(
  serviceOptions: Parameters<typeof serviceFixture>[0] & { readonly withFace?: boolean } = {},
  ownership: "owned" | "supplied" = "owned",
  postDraw?: SkiaDesktopEnvironmentOptions["postDraw"],
) {
  const serviceHost = serviceFixture(serviceOptions);
  const surfaceWidth =
    serviceOptions.surfacePixelWidth ??
    Math.ceil((serviceOptions.width ?? 12) * (serviceOptions.scale ?? 1));
  const surfaceHeight =
    serviceOptions.surfacePixelHeight ??
    Math.ceil((serviceOptions.height ?? 8) * (serviceOptions.scale ?? 1));
  const surface = requireFixture(
    kit.MakeSurface(surfaceWidth, surfaceHeight),
    "skia-desktop-environment.test.ts:146: expected kit.MakeSurface(surfaceWidth, surfaceHeight)",
  );
  let surfaceReads = 0;
  const hostSurface = {
    getCanvas: () => {
      surfaceReads++;
      return surface.getCanvas();
    },
    flush: () => {
      surface.flush();
    },
    width: () => surface.width(),
    height: () => surface.height(),
  } as unknown as typeof surface;
  const text = new SkiaText(kit, serviceOptions.withFace ? { ui: uiFace } : {});
  const disposed: string[] = [];
  const resource = <T>(value: T, name: string, dispose: () => void) =>
    ownership === "owned"
      ? ({
          ownership,
          value,
          dispose: () => {
            disposed.push(name);
            dispose();
          },
        } as const)
      : ({ ownership, value } as const);
  const options: SkiaDesktopEnvironmentOptions = {
    kit,
    frame: {
      surface: resource(hostSurface, "surface", () => {
        surface.dispose();
      }),
      surfacePixels: { width: surfaceWidth, height: surfaceHeight },
      geometry: {
        width: serviceOptions.width ?? 12,
        height: serviceOptions.height ?? 8,
        scale: serviceOptions.scale ?? 1,
      },
    },
    text: resource(text, "text", () => {
      text.dispose();
    }),
    services: resource(serviceHost.services, "services", () => {
      serviceHost.scheduler.dispose();
      serviceHost.keyboard.dispose();
    }),
    postDraw,
  };
  const host = await createSkiaDesktopEnvironment(options);
  return { ...serviceHost, surface, text, disposed, host, surfaceReads: () => surfaceReads };
}

function frameFixture(
  {
    width = 12,
    height = 8,
    scale = 1,
    pixelWidth = Math.ceil(width * scale),
    pixelHeight = Math.ceil(height * scale),
  }: {
    width?: number;
    height?: number;
    scale?: number;
    pixelWidth?: number;
    pixelHeight?: number;
  } = {},
  ownership: "owned" | "supplied" = "owned",
) {
  const surface = requireFixture(
    kit.MakeSurface(pixelWidth, pixelHeight),
    "skia-desktop-environment.test.ts:208: expected kit.MakeSurface(pixelWidth, pixelHeight)",
  );
  let disposals = 0;
  return {
    surface,
    target: {
      surface:
        ownership === "owned"
          ? {
              ownership,
              value: surface,
              dispose: () => {
                disposals++;
                surface.dispose();
              },
            }
          : { ownership, value: surface },
      surfacePixels: { width: pixelWidth, height: pixelHeight },
      geometry: { width, height, scale },
    } satisfies SkiaDesktopEnvironmentOptions["frame"],
    disposals: () => disposals,
  };
}

function pixel(surface: ReturnType<typeof kit.MakeSurface>, x: number, y = 4) {
  const image = requireFixture(
    surface,
    "skia-desktop-environment.test.ts:232: expected surface",
  ).makeImageSnapshot();
  try {
    return Array.from(
      requireFixture(
        image.readPixels(x, y, {
          width: 1,
          height: 1,
          colorType: kit.ColorType.RGBA_8888,
          alphaType: kit.AlphaType.Unpremul,
          colorSpace: kit.ColorSpace.SRGB,
        }),
        "skia-desktop-environment.test.ts:235: expected image.readPixels(x, y, { width: 1, height: 1, colorType: kit.ColorType.RGBA_8888, alphaType: kit.AlphaType.Unpremul, colorSpace: kit.ColorSpace.SRGB, ",
      ),
    );
  } finally {
    image.delete();
  }
}

test("multi-root host composes authored z, preserves mount options, and clears retired roots", async () => {
  const current = await hostFixture();
  const lower = new Box()
    .w(8)
    .h(8)
    .background(rgbColor(255, 0, 0));
  const upper = new Box()
    .w(8)
    .h(8)
    .background(rgbColor(0, 0, 255));
  const scope = createSemanticGroupScope();
  const lowerMount = current.host.environment.mount(lower, {
    semanticGroupScope: scope,
  });
  const upperMount = current.host.environment.mount(upper);
  const lowerTree = current.host.renderer.tree(lower.id);
  const upperTree = current.host.renderer.tree(upper.id);
  const other = recordingEnvironment();
  try {
    expect(() => other.environment.mount(new Box(), { semanticGroupScope: scope })).toThrow(
      "another input-routing domain",
    );
    current.host.renderer.command(upperTree, {
      type: "window-frame",
      id: upper.id,
      command: { type: "set-geometry", geometry: { left: 4 } },
    });
    expect(current.scheduler.pending).toBe(1);
    current.scheduler.advance(0);
    expect(pixel(current.surface, 1)).toEqual([255, 0, 0, 255]);
    expect(pixel(current.surface, 5)).toEqual([0, 0, 255, 255]);
    expect(current.scheduler.pending).toBe(0);

    current.host.renderer.command(lowerTree, {
      type: "window-frame",
      id: lower.id,
      command: { type: "set-geometry", geometry: { zIndex: 2 } },
    });
    current.scheduler.advance(0);
    expect(pixel(current.surface, 5)).toEqual([255, 0, 0, 255]);
    expect(
      current.host.renderer.command(lowerTree, {
        type: "window-frame",
        id: lower.id,
        command: { type: "read-authored-geometry" },
      }),
    ).toMatchObject({
      type: "window-frame",
      result: { type: "authored-geometry", geometry: { zIndex: 2 } },
    });

    current.host.renderer.command(lowerTree, {
      type: "window-frame",
      id: lower.id,
      command: { type: "set-geometry", geometry: { zIndex: null } },
    });
    current.scheduler.advance(0);
    expect(pixel(current.surface, 5)).toEqual([0, 0, 255, 255]);

    upperMount.dispose();
    current.scheduler.advance(0);
    expect(pixel(current.surface, 10)).toEqual([...themePalette("light").background.rgb, 255]);
    lowerMount.dispose();
    current.scheduler.advance(0);
    expect(pixel(current.surface, 1)).toEqual([...themePalette("light").background.rgb, 255]);
    expect(current.host.rootCount).toBe(0);
  } finally {
    other.environment.dispose();
    current.host.dispose();
  }
  expect(current.disposed).toEqual(["surface", "text", "services"]);
});

test("desktop Skia broker owns one semantic route across roots and rejects direct key ingress", async () => {
  const current = await hostFixture({ width: 240, height: 160 });
  const firstButton = new Button().w(40).h(24);
  const secondButton = new Button().w(40).h(24);
  const firstWindow = new Window({
    frame: {
      name: "first-broker-window",
      width: 100,
      height: 80,
      noTitlebar: true,
      noResize: true,
    },
  }).child(firstButton);
  const secondWindow = new Window({
    frame: {
      name: "second-broker-window",
      width: 100,
      height: 80,
      noTitlebar: true,
      noResize: true,
    },
  }).child(secondButton);
  let firstPresses = 0;
  let firstShortcuts = 0;
  let secondShortcuts = 0;
  widgetKernel(firstButton).onPressEvent(() => {
    firstPresses++;
  });
  let disposed = false;
  try {
    expect(current.host.renderer.inputConfig.keyboardDelivery).toBe("broker");
    expect(current.keyboardRegistrationCount()).toBe(0);
    const firstMount = current.host.environment.mount(firstWindow);
    const secondMount = current.host.environment.mount(secondWindow);
    expect(current.keyboardRegistrationCount()).toBe(1);
    firstWindow.onKey((event) => {
      if (event.key !== "1") return false;
      firstShortcuts++;
      return true;
    });
    secondWindow.onKey((event) => {
      if (event.key !== "2") return false;
      secondShortcuts++;
      return true;
    });

    firstWindow.reveal(false).selectInputLead(true);
    secondWindow.reveal(false).selectInputLead(false);
    firstButton.focus();
    const firstTree = current.host.renderer.tree(firstWindow.frameId());
    expect(firstTree.focus).toBe(firstButton.id);

    expect(() => current.host.renderer.key(firstTree, " ")).toThrow(
      "Broker Skia keyboard input must be delivered through UiKeyboard",
    );
    expect(() =>
      current.host.renderer.keySample(firstTree, {
        kind: "down",
        key: " ",
        code: "Space",
        repeat: false,
        composing: false,
        modifiers: { shift: false, alt: false, ctrl: false, meta: false },
      }),
    ).toThrow("Broker Skia keyboard input must be delivered through UiKeyboard");
    expect(firstTree.focus).toBe(firstButton.id);
    expect(firstTree.keyPressed).toBeNull();
    expect(firstPresses).toBe(0);

    current.keyboard.dispatch(key("down", " ", "Space"));
    expect(firstTree.keyPressed).toBe(firstButton.id);
    current.keyboard.dispatch(key("up", " ", "Space"));
    expect(firstTree.keyPressed).toBeNull();
    expect(firstPresses).toBe(1);

    firstWindow.selectInputLead(false);
    secondWindow.selectInputLead(true);
    current.keyboard.dispatch(key("down", "2", "Digit2"));
    current.keyboard.dispatch(key("up", "2", "Digit2"));
    expect(firstShortcuts).toBe(0);
    expect(secondShortcuts).toBe(1);
    expect(firstTree.focus).toBe(firstButton.id);

    secondMount.dispose();
    firstMount.dispose();
    expect(current.keyboardRegistrationDisposalCount()).toBe(0);
    current.host.dispose();
    disposed = true;
    expect(current.keyboardRegistrationDisposalCount()).toBe(1);
  } finally {
    if (!disposed) current.host.dispose();
  }
});

test("a window takes the pointer in the margins it asked for, where the pointer is", async () => {
  const current = await hostFixture({ width: 200, height: 120 });
  const inner = new Box().wFull().hFull();
  const seen: string[] = [];
  inner.onPointer((event) =>
    seen.push(`${event.phase} ${String(event.clientX)},${String(event.clientY)}`),
  );
  const root = new Box().w(100).h(60).child(inner);
  const mounted = current.host.environment.mount(root);
  const tree = current.host.renderer.tree(root.id);
  try {
    current.host.renderer.command(tree, {
      type: "window-frame",
      id: root.id,
      command: { type: "set-geometry", geometry: { left: 50, top: 30 } },
    });
    const at = (x: number, y: number) => {
      const receipt = current.host.inputRoots.snapshot().roots[0].measure();
      const { rect } = receipt;
      return (
        x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom && receipt.hit(x, y)
      );
    };
    expect([at(45, 60), at(60, 60)]).toEqual([false, true]);
    current.host.renderer.command(tree, {
      type: "window-frame",
      id: root.id,
      command: {
        type: "set-appearance",
        appearance: { inputMargins: { left: 10, top: 10, right: 10, bottom: 10 } },
      },
    });
    expect([at(45, 60), at(155, 95), at(39, 60), at(161, 60)]).toEqual([true, true, false, false]);
    current.host.inputRoots.snapshot().roots[0].pointer({
      type: "down",
      x: 45,
      y: 60,
      pointerId: 1,
      pointerType: "mouse",
      primary: true,
      button: 0,
      buttons: 1,
      modifiers: { shift: false, ctrl: false, alt: false, meta: false },
    });
    expect(seen).toContain("down 45,60");
    // It cannot take presses far from what it shows.
    current.host.renderer.command(tree, {
      type: "window-frame",
      id: root.id,
      command: {
        type: "set-appearance",
        appearance: { inputMargins: { left: 40, top: -50, right: 1e9, bottom: Number.NaN } },
      },
    });
    const { rect } = current.host.inputRoots.snapshot().roots[0].measure();
    expect([rect.left, rect.top, rect.right, rect.bottom]).toEqual([18, 30, 182, 90]);
  } finally {
    mounted.dispose();
    current.host.dispose();
  }
});

test("desktop input roots expose exact reverse paint revisions and cancel while retiring", async () => {
  const current = await hostFixture({ width: 40, height: 20 });
  const lower = new Box().w(20).h(20);
  const upper = new Box().w(20).h(20);
  const phases: string[] = [];
  upper.onPointerEvent((event) => phases.push(event.phase));
  const lowerMount = current.host.environment.mount(lower);
  const upperMount = current.host.environment.mount(upper);
  const lowerTree = current.host.renderer.tree(lower.id);
  const upperTree = current.host.renderer.tree(upper.id);
  try {
    const initial = current.host.inputRoots.snapshot();
    expect(initial.roots.map((root) => root.rootId)).toEqual([upper.id, lower.id]);
    const upperReceipt = initial.roots[0];
    const frame = upperReceipt.measure();
    expect(frame.current()).toBe(true);

    current.host.renderer.command(lowerTree, {
      type: "window-frame",
      id: lower.id,
      command: { type: "set-geometry", geometry: { zIndex: 3 } },
    });
    expect(initial.current()).toBe(false);
    expect(frame.current()).toBe(false);
    expect(current.host.inputRoots.snapshot().roots.map((root) => root.rootId)).toEqual([
      lower.id,
      upper.id,
    ]);
    const visibilitySnapshot = current.host.inputRoots.snapshot();
    upperTree.visible = false;
    upperTree.target.invalidate?.();
    expect(visibilitySnapshot.current()).toBe(false);
    expect(
      current.host.inputRoots
        .snapshot()
        .roots.find((root) => root.rootId === upper.id)
        ?.measure().visible,
    ).toBe(false);
    upperTree.visible = true;
    upperTree.target.invalidate?.();

    upperReceipt.pointer({
      type: "down",
      x: 2,
      y: 2,
      pointerId: 4,
      button: 0,
      buttons: 1,
      streamCapture: "confirmed",
    });
    expect(phases).toEqual(["enter", "down"]);
    expect(upperTree.presentationPath).toEqual([upper.id]);
    expect(upperTree.pointerLifetimes.has(4)).toBe(true);
    const release = current.host.inputRoots.onRootRetiring((root) => {
      if (root !== upperReceipt) return;
      expect(root.current()).toBe(false);
      expect(root.pointer({ type: "move", x: 2, y: 2, pointerId: 4, buttons: 1 })).toBe(false);
      current.host.inputRoots.cancelPointer(root, 4);
      expect(upperTree.presentationPath).toEqual([]);
      expect(upperTree.pointerPresentation).toBeNull();
      expect(upperTree.pointerLifetimes.has(4)).toBe(false);
      throw new Error("retirement observer failed");
    });
    expect(() => {
      upperMount.dispose();
    }).toThrow("retirement observer failed");
    release();
    expect(phases).toEqual(["enter", "down", "leave", "cancel"]);
    expect(current.host.rootCount).toBe(1);
    expect(() => current.host.renderer.tree(upper.id)).toThrow();
  } finally {
    lowerMount.dispose();
    current.host.dispose();
  }
});

test("Skia roots follow the shared parent, sheet, and other-window activation order", async () => {
  const current = await hostFixture({ width: 40, height: 20 });
  const parentRoot = new Box().w(20).h(20);
  const otherRoot = new Box().w(20).h(20);
  const sheetRoot = new Box().w(20).h(20);
  const mounts = [parentRoot, otherRoot, sheetRoot].map((root) =>
    current.host.environment.mount(root),
  );
  const policy = new DesktopWindowSystem(current.scheduler, {
    windowsChanged() {},
    windowOpened() {},
    windowClosing() {},
    windowClosed() {},
  });
  const adapterReleases: Array<() => void> = [];
  const semantic = (root: Box): Window => {
    let zIndex = 0;
    let revision = 0;
    let state = { active: false } as WindowFrameProjectionState;
    const tree = current.host.renderer.tree(root.id);
    const facade = {
      setGeometry: ({ zIndex: next }: { zIndex?: number | null }) => {
        if (next != null) {
          zIndex = next;
          current.host.renderer.command(tree, {
            type: "window-frame",
            id: root.id,
            command: { type: "set-geometry", geometry: { zIndex } },
          });
        }
      },
      authoredGeometry: () => ({ zIndex }),
      frameState: () => state,
      applyFrameState: (patch: Partial<WindowFrameProjectionState>) => {
        state = { ...state, ...patch };
        const accepted = ++revision;
        return { state, revision: accepted, current: () => revision === accepted };
      },
      captureFrameTransition: () => ({ state, revision, current: () => true }),
      group: () => null,
      isGroupLead: () => false,
      usesIndependentStack: () => false,
      isAlwaysOnTop: () => false,
      selectInputLead() {},
      releaseInputFocus() {},
      blockTitlePress: () => () => {},
      label: () => String(root.id),
      _presentationAlive: () => true,
    };
    const window = facade as unknown as Window;
    adapterReleases.push(registerWindowSystemAdapter(window, windowSystemDouble(facade)));
    return window;
  };
  const parent = semantic(parentRoot);
  const other = semantic(otherRoot);
  const sheet = semantic(sheetRoot);
  try {
    policy.register(parent);
    policy.register(other);
    policy.bringToFront(other);
    policy.register(sheet);
    const release = policy.presentTransient(sheet, parent);
    try {
      const frontToBack = () => current.host.inputRoots.snapshot().roots.map((root) => root.rootId);
      expect(frontToBack()).toEqual([otherRoot.id, sheetRoot.id, parentRoot.id]);
      policy.bringToFront(parent);
      expect(frontToBack()).toEqual([sheetRoot.id, parentRoot.id, otherRoot.id]);
      policy.bringToFront(other);
      expect(frontToBack()).toEqual([otherRoot.id, sheetRoot.id, parentRoot.id]);
    } finally {
      release();
    }
  } finally {
    policy.dispose();
    for (const mount of mounts) mount.dispose();
    current.host.dispose();
    for (const release of adapterReleases.reverse()) release();
  }
});

test("Skia window metadata and z geometry are closed and transactional", async () => {
  const current = await hostFixture();
  const root = new Box().w(4).h(4);
  const mount = current.host.environment.mount(root);
  const tree = current.host.renderer.tree(root.id);
  try {
    expect(() =>
      current.host.renderer.command(tree, {
        type: "window-frame",
        id: root.id,
        command: {
          type: "set-geometry",
          geometry: { left: 3, zIndex: 1.5 },
        },
      }),
    ).toThrow("finite integer");
    expect(
      current.host.renderer.command(tree, {
        type: "window-frame",
        id: root.id,
        command: { type: "read-authored-geometry" },
      }),
    ).toMatchObject({
      type: "window-frame",
      result: {
        type: "authored-geometry",
        geometry: { left: null, zIndex: null },
      },
    });
    for (const identity of [
      { app: "calc", classNames: "native-looking" },
      { app: "calc", trayId: "tray-calc" },
      { app: "calc", startClosed: "yes" as unknown as boolean },
      { app: "calc", userClosed: 1 as unknown as boolean },
      { app: "calc", nativeRole: "dialog" },
    ])
      expect(() =>
        current.host.renderer.command(tree, {
          type: "window-frame",
          id: root.id,
          command: { type: "configure", identity },
        }),
      ).toThrow();
    expect(tree.identity).toBeNull();
    current.host.renderer.command(tree, {
      type: "window-frame",
      id: root.id,
      command: {
        type: "configure",
        identity: {
          app: "calc",
          instanceKey: 2,
          startClosed: true,
          userClosed: true,
        },
      },
    });
    expect(tree.identity).toEqual({ app: "calc", instanceKey: 2 });

    // A program's geometry is not the user settling the frame (DOM parity:
    // settles come only from the end of a drag or resize).
    let settled = 0;
    root.onWindowFrameEvent((event) => {
      if (event.event.type === "geometry-settled") settled++;
    });
    current.host.renderer.command(tree, {
      type: "window-frame",
      id: root.id,
      command: { type: "set-geometry", geometry: { left: 2, zIndex: 3 } },
    });
    expect(settled).toBe(0);
    expect(
      current.host.renderer.command(tree, {
        type: "window-frame",
        id: root.id,
        command: { type: "read-authored-geometry" },
      }),
    ).toMatchObject({
      type: "window-frame",
      result: {
        type: "authored-geometry",
        geometry: { left: 2, zIndex: 3 },
      },
    });
    expect(current.scheduler.pending).toBeGreaterThan(0);
    current.scheduler.advance(0);
    expect(current.scheduler.pending).toBe(0);
  } finally {
    mount.dispose();
    current.host.dispose();
  }
});

test("drawing-time root replacement aborts the stale frame and schedules the replacement", async () => {
  let duringRead: (() => void) | null = null;
  const current = await hostFixture({
    reducedMotion: false,
    preferencesRead: () => duringRead?.(),
  });
  const animated = new Box().w(12).h(8).child(new Progress());
  const firstMount = current.host.environment.mount(animated);
  const replacement: { mount: ReturnType<typeof current.host.environment.mount> | null } = {
    mount: null,
  };
  duringRead = () => {
    duringRead = null;
    firstMount.dispose();
    replacement.mount = current.host.environment.mount(
      new Box()
        .w(12)
        .h(8)
        .background(rgbColor(30, 60, 90)),
    );
  };
  try {
    // A legal race, not a failure: the frame is skipped without throwing
    // out of the animation frame (which reached the desktop crash screen).
    expect(() => {
      current.scheduler.advance(0);
    }).not.toThrow();
    expect(current.host.rootCount).toBe(1);
    expect(current.scheduler.pending).toBe(1);
    current.scheduler.advance(0);
    expect(pixel(current.surface, 1)).toEqual([30, 60, 90, 255]);
    expect(current.scheduler.pending).toBe(0);
  } finally {
    replacement.mount?.dispose();
    current.host.dispose();
  }
});

test("a callback removing a later root is rejected before that stale root is observed", async () => {
  let duringRead: (() => void) | null = null;
  let reads = 0;
  const current = await hostFixture({
    reducedMotion: false,
    preferencesRead: () => {
      reads++;
      duringRead?.();
    },
  });
  const firstMount = current.host.environment.mount(new Box().w(6).h(8).child(new Progress()));
  const laterMount = current.host.environment.mount(new Box().w(6).h(8).child(new Progress()));
  reads = 0;
  duringRead = () => {
    duringRead = null;
    laterMount.dispose();
  };
  try {
    // A legal race, not a failure: the frame is skipped without throwing
    // out of the animation frame (which reached the desktop crash screen).
    expect(() => {
      current.scheduler.advance(0);
    }).not.toThrow();
    expect(reads).toBe(1);
    expect(current.host.rootCount).toBe(1);
    expect(current.scheduler.pending).toBe(1);
  } finally {
    firstMount.dispose();
    current.host.dispose();
  }
});

test("recursive drawing is rejected and disposal during observation defers native cleanup", async () => {
  let duringRead: (() => void) | null = null;
  const recursive = await hostFixture({
    reducedMotion: false,
    preferencesRead: () => duringRead?.(),
  });
  const recursiveMount = recursive.host.environment.mount(
    new Box().w(12).h(8).child(new Progress()),
  );
  duringRead = () => {
    duringRead = null;
    recursive.host.drawNow();
  };
  try {
    expect(() => {
      recursive.scheduler.advance(0);
    }).toThrow("drawing is already in progress");
    expect(recursive.surfaceReads()).toBe(0);
    recursive.host.drawNow();
    expect(recursive.surfaceReads()).toBe(1);
  } finally {
    recursiveMount.dispose();
    recursive.host.dispose();
  }

  let disposeDuringRead: (() => void) | null = null;
  const disposed = await hostFixture({
    reducedMotion: false,
    preferencesRead: () => disposeDuringRead?.(),
  });
  disposed.host.environment.mount(new Box().w(12).h(8).child(new Progress()));
  disposeDuringRead = () => {
    disposeDuringRead = null;
    disposed.host.dispose();
  };
  expect(() => {
    disposed.scheduler.advance(0);
  }).toThrow("environment is disposed");
  expect(disposed.surfaceReads()).toBe(0);
  expect(disposed.disposed).toEqual(["surface", "text", "services"]);
  disposed.host.dispose();
});

test("replacement admission disposal rejects before ownership transfer", async () => {
  const current = await hostFixture();
  const candidate = frameFixture();
  const target = {
    ...candidate.target,
    surface: {
      ownership: "owned" as const,
      get value() {
        current.host.dispose();
        return candidate.surface;
      },
      dispose: () => {
        if (candidate.target.surface.ownership === "owned") candidate.target.surface.dispose();
      },
    },
  };
  const result = current.host.replaceFrameTarget(target);
  expect(result.status).toBe("rejected");
  expect(candidate.disposals()).toBe(0);
  target.surface.dispose();
  expect(candidate.disposals()).toBe(1);
  expect(current.disposed).toEqual(["surface", "text", "services"]);
});

test("frame replacement publishes one authoritative geometry and rejects overflow before transfer", async () => {
  const current = await hostFixture({
    width: 12,
    height: 8,
    scale: 1,
    surfacePixelWidth: 24,
    surfacePixelHeight: 16,
  });
  const root = new Box()
    .w({ unit: "viewport-width", value: 100 })
    .h({ unit: "viewport-height", value: 100 })
    .background(rgbColor(12, 34, 56));
  const mount = current.host.environment.mount(root);
  const tree = current.host.renderer.tree(root.id);
  const publications: Array<{ width: number; height: number; scale: number }> = [];
  const unsubscribe = current.host.environment.services.geometry.subscribe(() => {
    publications.push(current.host.environment.services.geometry.read());
  });
  const next = frameFixture({ width: 10, height: 8, scale: 2, pixelWidth: 24, pixelHeight: 16 });
  const invalid = frameFixture({
    width: 13,
    height: 8,
    scale: 2,
    pixelWidth: 24,
    pixelHeight: 16,
  });
  try {
    current.scheduler.advance(0);
    const beforeReads = current.surfaceReads();
    expect(tree.rect(root.id)).toMatchObject({ width: 12, height: 8 });

    const installed = current.host.replaceFrameTarget(next.target);
    expect(installed.status).toBe("installed");
    if (installed.status !== "installed") throw installed.error;
    expect(installed.terminalError).toBeUndefined();
    expect(installed.receipt.current()).toBe(true);
    expect(publications).toEqual([{ width: 10, height: 8, scale: 2 }]);
    expect(current.disposed).toEqual(["surface"]);
    expect(current.scheduler.pending).toBe(1);
    expect(tree.rect(root.id)).toMatchObject({ width: 10, height: 8 });
    current.scheduler.advance(0);
    expect(current.surfaceReads()).toBe(beforeReads);
    expect(pixel(next.surface, 19)).toEqual([12, 34, 56, 255]);
    expect(pixel(next.surface, 21)).toEqual([...themePalette("light").background.rgb, 255]);

    const rejected = current.host.replaceFrameTarget(invalid.target);
    expect(rejected.status).toBe("rejected");
    if (rejected.status !== "rejected") throw new Error("overflow unexpectedly installed");
    expect(String(rejected.error)).toContain("requires 26x16 pixels; surface capacity is 24x16");
    expect(invalid.disposals()).toBe(0);
    invalid.surface.dispose();
    expect(tree.rect(root.id)).toMatchObject({ width: 10, height: 8 });
    expect(current.scheduler.pending).toBe(0);
  } finally {
    unsubscribe();
    mount.dispose();
    current.host.dispose();
  }
  expect(next.disposals()).toBe(1);
});

test("frame receipts identify the exact post-draw target and stale after replacement or disposal", async () => {
  const receipts: Parameters<NonNullable<SkiaDesktopEnvironmentOptions["postDraw"]>>[0][] = [];
  const current = await hostFixture({}, "owned", (receipt) => receipts.push(receipt));
  const mount = current.host.environment.mount(
    new Box()
      .w(12)
      .h(8)
      .background(rgbColor(70, 80, 90)),
  );
  const next = frameFixture();
  try {
    current.scheduler.advance(0);
    expect(receipts).toHaveLength(1);
    expect(receipts[0].current()).toBe(true);
    expect(receipts[0].frame.surface).not.toBe(next.surface);

    const installed = current.host.replaceFrameTarget(next.target);
    expect(installed.status).toBe("installed");
    if (installed.status !== "installed") throw installed.error;
    expect(receipts[0].current()).toBe(false);
    expect(installed.receipt.current()).toBe(true);
    current.scheduler.advance(0);
    expect(receipts.at(-1)).toBe(installed.receipt);
    expect(receipts.at(-1)?.frame.surface).toBe(next.surface);

    current.host.dispose();
    expect(installed.receipt.current()).toBe(false);
    expect(next.disposals()).toBe(1);
  } finally {
    mount.dispose();
    current.host.dispose();
  }
});

test("two roots continue on a replacement target without a second lifecycle owner", async () => {
  const current = await hostFixture();
  const left = current.host.environment.mount(
    new Box()
      .w(6)
      .h(8)
      .background(rgbColor(120, 20, 30)),
  );
  const rightRoot = new Box()
    .w(6)
    .h(8)
    .background(rgbColor(20, 30, 120));
  const right = current.host.environment.mount(rightRoot);
  current.host.renderer.command(current.host.renderer.tree(rightRoot.id), {
    type: "window-frame",
    id: rightRoot.id,
    command: { type: "set-geometry", geometry: { left: 6 } },
  });
  current.scheduler.advance(0);
  const next = frameFixture();
  const result = current.host.replaceFrameTarget(next.target);
  expect(result.status).toBe("installed");
  expect(current.host.rootCount).toBe(2);
  current.scheduler.advance(0);
  expect(pixel(next.surface, 2)).toEqual([120, 20, 30, 255]);
  expect(pixel(next.surface, 9)).toEqual([20, 30, 120, 255]);
  right.dispose();
  left.dispose();
  current.scheduler.advance(0);
  expect(current.host.rootCount).toBe(0);
  expect(current.scheduler.pending).toBe(0);
  current.host.dispose();
  expect(next.disposals()).toBe(1);
});

test("replacement and native cleanup are rejected during post-draw while disposal retains the frame", async () => {
  const rejected = frameFixture();
  let disposalState: string[] = [];
  let replacement: ReturnType<
    Awaited<ReturnType<typeof hostFixture>>["host"]["replaceFrameTarget"]
  > | null = null;
  let current!: Awaited<ReturnType<typeof hostFixture>>;
  current = await hostFixture({}, "owned", (receipt) => {
    expect(receipt.current()).toBe(true);
    replacement = current.host.replaceFrameTarget(rejected.target);
    expect(replacement.status).toBe("rejected");
    current.host.dispose();
    disposalState = [...current.disposed];
    expect(receipt.frame.surface.getCanvas()).toBeDefined();
  });
  current.host.environment.mount(new Box().w(12).h(8));
  current.scheduler.advance(0);
  expect(replacement?.status).toBe("rejected");
  expect(disposalState).toEqual([]);
  expect(current.disposed).toEqual(["surface", "text", "services"]);
  expect(rejected.disposals()).toBe(0);
  if (rejected.target.surface.ownership === "owned") rejected.target.surface.dispose();
  expect(rejected.disposals()).toBe(1);
});

test("post-draw failure closes the installed owner and reports cleanup without ambiguity", async () => {
  let fail = false;
  const current = await hostFixture({}, "owned", () => {
    if (fail) throw new Error("post-draw failed");
  });
  current.host.environment.mount(new Box().w(12).h(8));
  current.scheduler.advance(0);
  const next = frameFixture();
  const installed = current.host.replaceFrameTarget(next.target);
  expect(installed.status).toBe("installed");
  if (installed.status !== "installed") throw installed.error;
  fail = true;
  expect(() => {
    current.scheduler.advance(0);
  }).toThrow("post-draw failed");
  expect(installed.receipt.current()).toBe(false);
  expect(next.disposals()).toBe(1);
  expect(current.disposed).toEqual(["surface", "text", "services"]);
  expect(() => {
    current.host.dispose();
  }).not.toThrow();
  expect(next.disposals()).toBe(1);
});

test("geometry publication owns the candidate before callbacks and is terminal on failure", async () => {
  const throwing = await hostFixture();
  const candidate = frameFixture({ width: 10, height: 7, pixelWidth: 10, pixelHeight: 7 });
  const failure = new Error("geometry subscriber failed");
  throwing.host.environment.services.geometry.subscribe(() => {
    expect(throwing.host.environment.services.geometry.read()).toEqual({
      width: 10,
      height: 7,
      scale: 1,
    });
    throw failure;
  });
  const result = throwing.host.replaceFrameTarget(candidate.target);
  expect(result.status).toBe("installed");
  if (result.status !== "installed") throw result.error;
  expect(result.terminalError).toBe(failure);
  expect(result.receipt.current()).toBe(false);
  expect(candidate.disposals()).toBe(1);
  expect(throwing.disposed).toEqual(["surface", "text", "services"]);
  expect(() => {
    throwing.host.drawNow();
  }).toThrow("environment is disposed");

  const disposing = await hostFixture();
  const nested = frameFixture();
  const installed = frameFixture({ width: 11, height: 8, pixelWidth: 11, pixelHeight: 8 });
  let nestedResult: ReturnType<typeof disposing.host.replaceFrameTarget> | null = null;
  let duringPublication: string[] = [];
  disposing.host.environment.services.geometry.subscribe(() => {
    nestedResult = disposing.host.replaceFrameTarget(nested.target);
    disposing.host.dispose();
    duringPublication = [...disposing.disposed];
  });
  const disposedResult = disposing.host.replaceFrameTarget(installed.target);
  expect(disposedResult.status).toBe("installed");
  expect(nestedResult?.status).toBe("rejected");
  expect(duringPublication).toEqual([]);
  expect(disposing.disposed).toEqual(["surface", "text", "services"]);
  expect(installed.disposals()).toBe(1);
  expect(nested.disposals()).toBe(0);
  if (nested.target.surface.ownership === "owned") nested.target.surface.dispose();
});

test("geometry publication skips removed listeners, reaches later listeners, and rejects drawing", async () => {
  const current = await hostFixture();
  const calls: string[] = [];
  let unsubscribeSecond = () => {};
  current.host.environment.services.geometry.subscribe(() => {
    calls.push("first");
    unsubscribeSecond();
    expect(() => {
      current.host.drawNow();
    }).toThrow("Skia desktop drawing is not allowed during host callbacks");
  });
  unsubscribeSecond = current.host.environment.services.geometry.subscribe(() => {
    calls.push("removed");
  });
  current.host.environment.services.geometry.subscribe(() => {
    calls.push("last");
    expect(current.host.environment.services.geometry.read()).toEqual({
      width: 10,
      height: 7,
      scale: 1,
    });
  });

  const candidate = frameFixture({ width: 10, height: 7, pixelWidth: 10, pixelHeight: 7 });
  const result = current.host.replaceFrameTarget(candidate.target);
  expect(result.status).toBe("installed");
  if (result.status !== "installed") throw result.error;
  expect(result.terminalError).toBeUndefined();
  expect(calls).toEqual(["first", "last"]);
  expect(result.receipt.current()).toBe(true);

  current.host.dispose();
  expect(candidate.disposals()).toBe(1);
});

test("old cleanup failure is terminal, attempts every new owner, and never double-disposes", async () => {
  const fixture = serviceFixture({ width: 12, height: 8 });
  const initial = requireFixture(
    kit.MakeSurface(12, 8),
    "skia-desktop-environment.test.ts:1037: expected kit.MakeSurface(12, 8)",
  );
  const text = new SkiaText(kit, {});
  const retired: string[] = [];
  const host = await createSkiaDesktopEnvironment({
    kit,
    frame: {
      surface: {
        ownership: "owned",
        value: initial,
        dispose: () => {
          retired.push("old");
          initial.dispose();
          throw new Error("old cleanup failed");
        },
      },
      surfacePixels: { width: 12, height: 8 },
      geometry: { width: 12, height: 8, scale: 1 },
    },
    text: {
      ownership: "owned",
      value: text,
      dispose: () => {
        retired.push("text");
        text.dispose();
      },
    },
    services: {
      ownership: "owned",
      value: fixture.services,
      dispose: () => {
        retired.push("services");
        fixture.scheduler.dispose();
        fixture.keyboard.dispose();
      },
    },
  });
  const candidate = frameFixture();
  const result = host.replaceFrameTarget(candidate.target);
  expect(result.status).toBe("installed");
  if (result.status !== "installed") throw result.error;
  expect(result.terminalError).toBeInstanceOf(Error);
  expect(retired).toEqual(["old", "text", "services"]);
  expect(candidate.disposals()).toBe(1);
  expect(() => {
    host.dispose();
  }).not.toThrow();
  expect(retired).toEqual(["old", "text", "services"]);
  expect(candidate.disposals()).toBe(1);
});

test("actual extent mismatch and allocation failure preserve the live target and caller ownership", async () => {
  const current = await hostFixture();
  const root = new Box()
    .w(12)
    .h(8)
    .background(rgbColor(11, 22, 33));
  current.host.environment.mount(root);
  current.scheduler.advance(0);
  const before = pixel(current.surface, 1);

  const mismatched = frameFixture({ pixelWidth: 12, pixelHeight: 8 });
  const mismatch = current.host.replaceFrameTarget({
    ...mismatched.target,
    surfacePixels: { width: 11, height: 8 },
    geometry: { width: 11, height: 8, scale: 1 },
  });
  expect(mismatch.status).toBe("rejected");
  expect(String(mismatch.status === "rejected" ? mismatch.error : "")).toContain(
    "does not match actual surface 12x8",
  );
  expect(mismatched.disposals()).toBe(0);

  const unavailable = requireFixture(
    kit.MakeSurface(12, 8),
    "skia-desktop-environment.test.ts:1107: expected kit.MakeSurface(12, 8)",
  );
  let unavailableDisposals = 0;
  const unavailableTarget: SkiaDesktopEnvironmentOptions["frame"] = {
    surface: {
      ownership: "owned",
      get value() {
        throw new Error("allocation failed");
      },
      dispose: () => {
        unavailableDisposals++;
        unavailable.dispose();
      },
    },
    surfacePixels: { width: 12, height: 8 },
    geometry: { width: 12, height: 8, scale: 1 },
  };
  const allocationFailure = current.host.replaceFrameTarget(unavailableTarget);
  expect(allocationFailure.status).toBe("rejected");
  expect(String(allocationFailure.status === "rejected" ? allocationFailure.error : "")).toContain(
    "allocation failed",
  );
  expect(unavailableDisposals).toBe(0);
  current.host.drawNow();
  expect(pixel(current.surface, 1)).toEqual(before);
  expect(current.host.rootCount).toBe(1);

  if (mismatched.target.surface.ownership === "owned") mismatched.target.surface.dispose();
  if (unavailableTarget.surface.ownership === "owned") unavailableTarget.surface.dispose();
  expect(unavailableDisposals).toBe(1);
  current.host.dispose();
});

test("a supplied replacement is never disposed by the host", async () => {
  const current = await hostFixture();
  const supplied = frameFixture({}, "supplied");
  const result = current.host.replaceFrameTarget(supplied.target);
  expect(result.status).toBe("installed");
  current.host.dispose();
  expect(supplied.disposals()).toBe(0);
  expect(supplied.surface.getCanvas()).toBeDefined();
  supplied.surface.dispose();
});

test("invalid initial target fails before mount and still retires every acquired owner", async () => {
  const fixture = serviceFixture();
  const surface = requireFixture(
    kit.MakeSurface(12, 8),
    "skia-desktop-environment.test.ts:1152: expected kit.MakeSurface(12, 8)",
  );
  const text = new SkiaText(kit, {});
  const retired: string[] = [];
  {
    expect(
      createSkiaDesktopEnvironment({
        kit,
        frame: {
          surface: {
            ownership: "owned",
            value: surface,
            dispose: () => {
              retired.push("surface");
              surface.dispose();
            },
          },
          surfacePixels: { width: 11, height: 8 },
          geometry: { width: 11, height: 8, scale: 1 },
        },
        text: {
          ownership: "owned",
          value: text,
          dispose: () => {
            retired.push("text");
            text.dispose();
          },
        },
        services: {
          ownership: "owned",
          value: fixture.services,
          dispose: () => {
            retired.push("services");
            fixture.scheduler.dispose();
            fixture.keyboard.dispose();
          },
        },
      }),
    ).rejects.toThrow("does not match actual surface 12x8");
    await Promise.resolve();
  }
  expect(retired).toEqual(["surface", "text", "services"]);
});

test("visible painter animation schedules frames and hidden or retired roots become idle", async () => {
  const current = await hostFixture({ reducedMotion: false });
  const root = new Box().w(12).h(8).child(new Progress());
  const mount = current.host.environment.mount(root);
  const tree = current.host.renderer.tree(root.id);
  try {
    current.scheduler.advance(0);
    expect(current.scheduler.pending).toBe(1);
    current.scheduler.advance(16);
    expect(current.scheduler.pending).toBe(1);

    tree.visible = false;
    root.opacity(0.9).flush();
    current.scheduler.advance(0);
    expect(current.scheduler.pending).toBe(0);

    tree.visible = true;
    root.opacity(0.8).flush();
    expect(current.scheduler.pending).toBe(1);
    current.scheduler.advance(0);
    expect(current.scheduler.pending).toBe(1);

    mount.dispose();
    current.scheduler.advance(0);
    expect(current.scheduler.pending).toBe(0);
  } finally {
    current.host.dispose();
  }
});

test("an unchanged re-applied patch schedules no frame", async () => {
  const current = await hostFixture({ withFace: true });
  const label = new Text("12:00");
  const root = new Box().w(12).h(8).child(label);
  const mount = current.host.environment.mount(root);
  const tree = current.host.renderer.tree(root.id);
  try {
    root.flush();
    current.scheduler.advance(0);
    expect(current.scheduler.pending).toBe(0);
    // A clock re-sends the text it already shows, once a second.
    const changed = current.host.renderer.apply(tree, [
      { type: "content", id: label.id, changes: { text: "12:00" } },
    ]);
    expect(changed).toBe(false);
    expect(current.scheduler.pending).toBe(0);
  } finally {
    mount.dispose();
    current.host.dispose();
  }
});

test("a changed text value still schedules a frame", async () => {
  const current = await hostFixture({ withFace: true });
  const label = new Text("12:00");
  const root = new Box().w(12).h(8).child(label);
  const mount = current.host.environment.mount(root);
  const tree = current.host.renderer.tree(root.id);
  try {
    root.flush();
    current.scheduler.advance(0);
    expect(current.scheduler.pending).toBe(0);
    const changed = current.host.renderer.apply(tree, [
      { type: "content", id: label.id, changes: { text: "12:01" } },
    ]);
    expect(changed).toBe(true);
    expect(current.scheduler.pending).toBe(1);
    current.scheduler.advance(0);
    expect(current.scheduler.pending).toBe(0);
    // The widget's own path reaches the same answer.
    label.text("12:02");
    root.flush();
    expect(current.scheduler.pending).toBe(1);
  } finally {
    mount.dispose();
    current.host.dispose();
  }
});

test("an apply that changes hidden, enabled or focusable scene state still schedules a frame", async () => {
  const current = await hostFixture({ withFace: true });
  const button = new Button("OK");
  const root = new Box().w(12).h(8).child(button);
  const mount = current.host.environment.mount(root);
  const tree = current.host.renderer.tree(root.id);
  try {
    root.flush();
    current.scheduler.advance(0);
    expect(current.scheduler.pending).toBe(0);
    expect(
      current.host.renderer.apply(tree, [
        { type: "layout", id: button.id, changes: { hidden: true } },
      ]),
    ).toBe(true);
    expect(current.scheduler.pending).toBe(1);
    current.scheduler.advance(0);
    expect(
      current.host.renderer.apply(tree, [
        { type: "layout", id: button.id, changes: { hidden: false } },
      ]),
    ).toBe(true);
    expect(current.scheduler.pending).toBe(1);
    current.scheduler.advance(0);
    // Interaction state the kernel sends as a control patch.
    expect(
      current.host.renderer.apply(tree, [
        { type: "control", id: button.id, changes: { enabled: false } },
      ]),
    ).toBe(true);
    expect(current.scheduler.pending).toBe(1);
    current.scheduler.advance(0);
    expect(
      current.host.renderer.apply(tree, [
        { type: "semantics", id: button.id, changes: { focusable: true } },
      ]),
    ).toBe(true);
    expect(current.scheduler.pending).toBe(1);
  } finally {
    mount.dispose();
    current.host.dispose();
  }
});

test("an empty content poke from an editing session still schedules a frame", async () => {
  const current = await hostFixture({ withFace: true });
  const label = new Text("12:00");
  const root = new Box().w(12).h(8).child(label);
  const mount = current.host.environment.mount(root);
  const tree = current.host.renderer.tree(root.id);
  try {
    root.flush();
    current.scheduler.advance(0);
    expect(current.scheduler.pending).toBe(0);
    expect(
      current.host.renderer.apply(tree, [{ type: "content", id: label.id, changes: {} }]),
    ).toBe(true);
    expect(current.scheduler.pending).toBe(1);
  } finally {
    mount.dispose();
    current.host.dispose();
  }
});

test("a checked-only or value-only patch (Check/Slider staging) still schedules a frame", async () => {
  const current = await hostFixture({ withFace: true });
  const box = new Checkbox("Option");
  const slider = new Slider();
  const root = new Box().w(12).h(8).child(box).child(slider);
  const mount = current.host.environment.mount(root);
  const tree = current.host.renderer.tree(root.id);
  try {
    root.flush();
    current.scheduler.advance(0);
    expect(current.scheduler.pending).toBe(0);
    // Staging holds these back as a projection the next paint accepts, so the
    // scene revision does not move.
    expect(
      current.host.renderer.apply(tree, [
        { type: "control", id: box.id, changes: { checked: true } },
      ]),
    ).toBe(true);
    expect(current.scheduler.pending).toBe(1);
    current.scheduler.advance(0);
    expect(
      current.host.renderer.apply(tree, [
        { type: "control", id: slider.id, changes: { value: 0.5 } },
      ]),
    ).toBe(true);
    expect(current.scheduler.pending).toBe(1);
  } finally {
    mount.dispose();
    current.host.dispose();
  }
});

test("font/setup failure unwinds every owned resource while supplied resources survive disposal", async () => {
  const roles: string[][] = [];
  const failedServices = serviceFixture({
    fontReady: (required) => {
      return fixturePromise(() => {
        roles.push([...required]);
      });
    },
    preferencesSubscribe: () => {
      throw new Error("subscription failed");
    },
  });
  const failedSurface = requireFixture(
    kit.MakeSurface(12, 8),
    "skia-desktop-environment.test.ts:1377: expected kit.MakeSurface(12, 8)",
  );
  const failedText = new SkiaText(kit, {});
  const disposed: string[] = [];
  {
    expect(
      createSkiaDesktopEnvironment({
        kit,
        frame: {
          surface: {
            ownership: "owned",
            value: failedSurface,
            dispose: () => {
              disposed.push("surface");
              failedSurface.dispose();
              throw new Error("surface cleanup failed");
            },
          },
          surfacePixels: { width: 12, height: 8 },
          geometry: { width: 12, height: 8, scale: 1 },
        },
        text: {
          ownership: "owned",
          value: failedText,
          dispose: () => {
            disposed.push("text");
            failedText.dispose();
          },
        },
        services: {
          ownership: "owned",
          value: failedServices.services,
          dispose: () => {
            disposed.push("services");
            failedServices.scheduler.dispose();
            failedServices.keyboard.dispose();
          },
        },
      }),
    ).rejects.toBeInstanceOf(AggregateError);
    await Promise.resolve();
  }
  expect(roles).toEqual([["ui", "mono", "display"]]);
  expect(disposed).toEqual(["surface", "text", "services"]);

  const supplied = await hostFixture({}, "supplied");
  supplied.host.dispose();
  supplied.host.dispose();
  expect(supplied.disposed).toEqual([]);
  expect(supplied.surface.getCanvas()).toBeDefined();
  supplied.surface.dispose();
  supplied.text.dispose();
  supplied.scheduler.dispose();
  supplied.keyboard.dispose();
});

test("failed root admission leaves the host reusable and disposal errors retire every owner once", async () => {
  const reusable = await hostFixture();
  expect(() => reusable.host.environment.mount(new TestWidgetNode("media-player"))).toThrow(
    "rejected initial-snapshot widget",
  );
  expect(reusable.host.rootCount).toBe(0);
  expect(reusable.scheduler.pending).toBe(0);
  const accepted = reusable.host.environment.mount(new Box().w(2).h(2));
  expect(reusable.host.rootCount).toBe(1);
  accepted.dispose();
  reusable.host.dispose();

  const services = serviceFixture({ width: 4, height: 4 });
  const surface = requireFixture(
    kit.MakeSurface(4, 4),
    "skia-desktop-environment.test.ts:1442: expected kit.MakeSurface(4, 4)",
  );
  const text = new SkiaText(kit, {});
  const retired: string[] = [];
  const host = await createSkiaDesktopEnvironment({
    kit,
    frame: {
      surface: {
        ownership: "owned",
        value: surface,
        dispose: () => {
          retired.push("surface");
          surface.dispose();
          throw new Error("surface teardown failed");
        },
      },
      surfacePixels: { width: 4, height: 4 },
      geometry: { width: 4, height: 4, scale: 1 },
    },
    text: {
      ownership: "owned",
      value: text,
      dispose: () => {
        retired.push("text");
        text.dispose();
        throw new Error("text teardown failed");
      },
    },
    services: {
      ownership: "owned",
      value: services.services,
      dispose: () => {
        retired.push("services");
        services.scheduler.dispose();
        services.keyboard.dispose();
      },
    },
  });
  expect(() => {
    host.dispose();
  }).toThrow(AggregateError);
  expect(retired).toEqual(["surface", "text", "services"]);
  expect(() => {
    host.dispose();
  }).not.toThrow();
  expect(retired).toEqual(["surface", "text", "services"]);
});

async function acquiredHostFixture(
  hooks: {
    available?: () => boolean;
    acquire?: () => void;
    present?: () => void;
    release?: () => void;
    postDraw?: SkiaDesktopEnvironmentOptions["postDraw"];
  } = {},
) {
  const services = serviceFixture();
  const text = new SkiaText(kit, {});
  const events: string[] = [];
  const surfaces: ReturnType<typeof kit.MakeSurface>[] = [];
  const host = await createSkiaDesktopEnvironment({
    kit,
    text: {
      ownership: "owned",
      value: text,
      dispose: () => {
        text.dispose();
      },
    },
    services: { ownership: "supplied", value: services.services },
    presentation: {
      geometry: {
        surfacePixels: { width: 12, height: 8 },
        geometry: { width: 12, height: 8, scale: 1 },
      },
      acquireFrame(geometry) {
        if (hooks.available?.() === false) return null;
        const id = surfaces.length;
        events.push(`acquire:${String(id)}`);
        const surface = requireFixture(
          kit.MakeSurface(geometry.surfacePixels.width, geometry.surfacePixels.height),
          "skia-desktop-environment.test.ts:1511: expected kit.MakeSurface( geometry.surfacePixels.width, geometry.surfacePixels.height, )",
        );
        surfaces.push(surface);
        try {
          hooks.acquire?.();
        } catch (error) {
          surface.dispose();
          throw error;
        }
        return {
          surface,
          present() {
            events.push(`present:${String(id)}`);
            hooks.present?.();
          },
          release() {
            events.push(`release:${String(id)}`);
            surface.dispose();
            hooks.release?.();
          },
        };
      },
    },
    postDraw: hooks.postDraw,
  });
  return {
    ...services,
    host,
    events,
    surfaces,
    dispose() {
      host.dispose();
      services.scheduler.dispose();
      services.keyboard.dispose();
    },
  };
}

test("desktop samples cover acquisition and presentation and report skipped acquisitions", async () => {
  let available = true;
  const current = await acquiredHostFixture({ available: () => available });
  try {
    current.host.environment.mount(new Box().w(12).h(8));
    // Install the diagnostics before explicitly enabling the test collector.
    current.scheduler.advance(16);
    skiaFrameProfiler.reset();
    skiaFrameProfiler.enabled = true;
    current.host.drawNow();
    let samples = skiaFrameProfiler.frames();
    expect(samples).toHaveLength(1);
    expect(samples[0].scope).toBe("desktop");
    expect(samples[0].outcome).toBe("presented");
    expect(samples[0].scheduleDelay).toBeUndefined();
    for (const name of ["acquire", "compose", "post", "present"] as const)
      expect(samples[0].phases[name]).toBeDefined();
    available = false;
    current.host.drawNow();
    samples = skiaFrameProfiler.frames();
    expect(samples).toHaveLength(2);
    expect(samples[1].outcome).toBe("skipped");
    expect(samples[1].phases.present).toBeUndefined();
  } finally {
    skiaFrameProfiler.enabled = false;
    skiaFrameProfiler.reset();
    current.dispose();
  }
});

test("scheduled desktop samples report the interval between scheduler callbacks", async () => {
  const current = await acquiredHostFixture({});
  try {
    const root = new Box().w(12).h(8);
    current.host.environment.mount(root);
    // Install the diagnostics, then profile from the very first callback.
    current.host.drawNow();
    skiaFrameProfiler.reset();
    skiaFrameProfiler.enabled = true;
    root.w(10);
    current.scheduler.advance(16);
    root.w(11);
    current.scheduler.advance(16);
    const samples = skiaFrameProfiler.frames();
    expect(samples).toHaveLength(2);
    expect(samples[0].interval).toBeUndefined();
    expect(samples[1].interval).toBeCloseTo(16, 5);
  } finally {
    skiaFrameProfiler.enabled = false;
    skiaFrameProfiler.reset();
    current.dispose();
  }
});

test("frame-local acquisition paints fresh surfaces and releases exact receipts without idle acquisitions", async () => {
  const receipts: Parameters<NonNullable<SkiaDesktopEnvironmentOptions["postDraw"]>>[0][] = [];
  const painted: number[][] = [];
  const current = await acquiredHostFixture({
    postDraw: (receipt) => {
      receipts.push(receipt);
      painted.push(pixel(receipt.frame.surface, 2));
    },
  });
  try {
    const root = new Box()
      .w(12)
      .h(8)
      .background(rgbColor(12, 34, 56));
    current.host.environment.mount(root);
    current.host.inputRoots.snapshot().roots[0].measure();
    expect(current.events).toEqual([]);
    current.scheduler.advance(0);
    expect(current.events).toEqual(["acquire:0", "present:0", "release:0"]);
    expect(receipts[0].current()).toBe(false);
    expect(receipts[0].frame.surface).toBe(
      requireFixture(
        current.surfaces[0],
        "skia-desktop-environment.test.ts:1625: expected current.surfaces[0]",
      ),
    );
    current.scheduler.advance(0);
    expect(current.events).toHaveLength(3);
    root.w(10);
    current.scheduler.advance(0);
    expect(current.events).toEqual([
      "acquire:0",
      "present:0",
      "release:0",
      "acquire:1",
      "present:1",
      "release:1",
    ]);
    expect(receipts[1].frame.surface).not.toBe(receipts[0].frame.surface);
    expect(receipts[1].current()).toBe(false);
    expect(painted).toEqual([
      [12, 34, 56, 255],
      [12, 34, 56, 255],
    ]);
  } finally {
    current.dispose();
  }
});

test("temporarily unavailable presentation skips painting and resumes on explicit draw", async () => {
  let available = false;
  let painted = 0;
  const current = await acquiredHostFixture({
    available: () => available,
    postDraw: () => painted++,
  });
  try {
    const root = new Box()
      .w(12)
      .h(8)
      .background(rgbColor(12, 34, 56));
    current.host.environment.mount(root);
    current.scheduler.advance(0);
    expect(current.events).toEqual([]);
    expect(painted).toBe(0);

    root.w(10);
    current.scheduler.advance(0);
    expect(current.events).toEqual([]);
    expect(painted).toBe(0);

    available = true;
    current.host.drawNow();
    expect(current.events).toEqual(["acquire:0", "present:0", "release:0"]);
    expect(painted).toBe(1);
    expect(current.host.rootCount).toBe(1);
  } finally {
    current.dispose();
  }
});

test("acquired frame release runs immediately after paint failure without presenting", async () => {
  const failure = new Error("paint failed");
  const current = await acquiredHostFixture();
  try {
    current.host.renderer.drawSurface = () => {
      throw failure;
    };
    expect(() => {
      current.host.drawNow();
    }).toThrow(failure);
    expect(current.events).toEqual(["acquire:0", "release:0"]);
  } finally {
    current.dispose();
  }
});

test("a frame skipped for a composition change releases without presenting", async () => {
  const current = await acquiredHostFixture();
  try {
    const draw = current.host.renderer.drawSurface.bind(current.host.renderer);
    let skip = true;
    current.host.renderer.drawSurface = (...args) => {
      if (!skip) return draw(...args);
      skip = false;
      return false;
    };
    expect(() => {
      current.host.drawNow();
    }).not.toThrow();
    expect(current.events).toEqual(["acquire:0", "release:0"]);
  } finally {
    current.dispose();
  }
});

test("acquisition remains guarded against recursive draws and geometry mutation", async () => {
  let current!: Awaited<ReturnType<typeof acquiredHostFixture>>;
  current = await acquiredHostFixture({
    acquire: () => {
      expect(() => {
        current.host.drawNow();
      }).toThrow("drawing is already in progress");
      expect(() => {
        current.host.updateGeometry({
          geometry: { width: 4, height: 4, scale: 1 },
          surfacePixels: { width: 4, height: 4 },
        });
      }).toThrow("geometry update is not allowed during host callbacks");
    },
  });
  try {
    current.host.drawNow();
    expect(current.events).toEqual(["acquire:0", "present:0", "release:0"]);
  } finally {
    current.dispose();
  }
});

test("disposal during acquisition releases returned frame without painting or presenting", async () => {
  let current!: Awaited<ReturnType<typeof acquiredHostFixture>>;
  let paints = 0;
  current = await acquiredHostFixture({
    acquire: () => {
      current.host.dispose();
    },
  });
  current.host.renderer.drawSurface = () => {
    paints++;
    return true;
  };
  try {
    expect(() => {
      current.host.drawNow();
    }).toThrow("disposed during acquisition");
    expect(paints).toBe(0);
    expect(current.events).toEqual(["acquire:0", "release:0"]);
  } finally {
    current.dispose();
  }
});

test("post-paint disposal cancels presentation but releases the exact frame", async () => {
  let current!: Awaited<ReturnType<typeof acquiredHostFixture>>;
  current = await acquiredHostFixture({
    postDraw: () => {
      current.host.dispose();
    },
  });
  try {
    current.host.drawNow();
    expect(current.events).toEqual(["acquire:0", "release:0"]);
  } finally {
    current.dispose();
  }
});

test("present failure still releases and retires the host", async () => {
  const failure = new Error("native geometry revision changed");
  const current = await acquiredHostFixture({
    present: () => {
      throw failure;
    },
  });
  try {
    expect(() => {
      current.host.drawNow();
    }).toThrow(failure);
    expect(current.events).toEqual(["acquire:0", "present:0", "release:0"]);
    expect(() => {
      current.host.drawNow();
    }).toThrow("disposed");
  } finally {
    current.dispose();
  }
});

test("paint and release failures retain both errors and release only once", async () => {
  const paint = new Error("paint failed");
  const release = new Error("release failed");
  const current = await acquiredHostFixture({
    release: () => {
      throw release;
    },
  });
  current.host.renderer.drawSurface = () => {
    throw paint;
  };
  try {
    let failure: unknown;
    try {
      current.host.drawNow();
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(AggregateError);
    expect((failure as AggregateError).errors).toEqual([paint, release]);
    expect(current.events).toEqual(["acquire:0", "release:0"]);
    current.host.dispose();
    expect(current.events).toHaveLength(2);
  } finally {
    current.dispose();
  }
});

test("a scale taken from the pixels fits them, and one that is too big does not", async () => {
  const current = await acquiredHostFixture();
  try {
    // 385 x (481 / 385) is a hair over 481.
    const surfacePixels = { width: 481, height: 200 };
    const at = (scale: number) => ({ geometry: { width: 385, height: 160, scale }, surfacePixels });
    expect(385 * (481 / 385)).toBeGreaterThan(481);
    current.host.updateGeometry(at(481 / 385));
    expect(() => {
      current.host.updateGeometry(at(1.26));
    }).toThrow("surface capacity is 481x200");
  } finally {
    current.dispose();
  }
});

test("persistent geometry updates require no drawable and unchanged geometry does not redraw", async () => {
  const current = await acquiredHostFixture();
  try {
    const next = {
      geometry: { width: 10, height: 6, scale: 2 },
      surfacePixels: { width: 20, height: 12 },
    };
    let notifications = 0;
    current.host.environment.services.geometry.subscribe(() => notifications++);
    current.host.updateGeometry(next);
    expect(current.events).toEqual([]);
    expect(notifications).toBe(1);
    expect(current.host.environment.services.geometry.read()).toEqual(next.geometry);
    current.scheduler.advance(0);
    expect(current.events).toEqual(["acquire:0", "present:0", "release:0"]);
    current.host.updateGeometry(next);
    current.scheduler.advance(0);
    expect(notifications).toBe(1);
    expect(current.events).toHaveLength(3);
  } finally {
    current.dispose();
  }
});

// #2930: a rotation can move iOS's safe area without changing the size. That
// is a geometry change: the listeners (the viewport, the work area, the
// taskbar) hear it, and the geometry carries the insets.
test("a geometry update that moves only the safe area notifies and carries it", async () => {
  const current = await acquiredHostFixture();
  try {
    const sized = {
      geometry: { width: 10, height: 6, scale: 2 },
      surfacePixels: { width: 20, height: 12 },
    };
    let notifications = 0;
    current.host.environment.services.geometry.subscribe(() => notifications++);
    current.host.updateGeometry(sized);
    expect(notifications).toBe(1);
    const insets = { top: 2, right: 0, bottom: 1, left: 0 };
    current.host.updateGeometry({ ...sized, geometry: { ...sized.geometry, safeArea: insets } });
    expect(notifications).toBe(2);
    expect(current.host.environment.services.geometry.read().safeArea).toEqual(insets);
    // The same insets again are no change.
    current.host.updateGeometry({
      ...sized,
      geometry: { ...sized.geometry, safeArea: { ...insets } },
    });
    expect(notifications).toBe(2);
    // Bad values are no inset.
    current.host.updateGeometry({
      ...sized,
      geometry: { ...sized.geometry, safeArea: { top: -4, right: Number.NaN, bottom: 1, left: 0 } },
    });
    expect(current.host.environment.services.geometry.read().safeArea).toEqual({
      top: 0,
      right: 0,
      bottom: 1,
      left: 0,
    });
  } finally {
    current.dispose();
  }
});

test("failed acquisition owns no renderer receipt and never attempts presentation", async () => {
  const failure = new Error("acquire failed before returning a receipt");
  const current = await acquiredHostFixture({
    acquire: () => {
      throw failure;
    },
  });
  let paints = 0;
  current.host.renderer.drawSurface = () => {
    paints++;
    return true;
  };
  try {
    expect(() => {
      current.host.drawNow();
    }).toThrow(failure);
    expect(current.events).toEqual(["acquire:0"]);
    expect(paints).toBe(0);
  } finally {
    current.dispose();
  }
});

test("release remains guarded and cannot recursively acquire another drawable", async () => {
  let current!: Awaited<ReturnType<typeof acquiredHostFixture>>;
  current = await acquiredHostFixture({
    release: () => {
      expect(() => {
        current.host.drawNow();
      }).toThrow("drawing is already in progress");
    },
  });
  try {
    current.host.drawNow();
    expect(current.events).toEqual(["acquire:0", "present:0", "release:0"]);
  } finally {
    current.dispose();
  }
});

test("static frame replacement still rejects the same supplied surface identity", async () => {
  let receipt: Parameters<NonNullable<SkiaDesktopEnvironmentOptions["postDraw"]>>[0] | undefined;
  const current = await hostFixture({}, "supplied", (value) => {
    receipt = value;
  });
  try {
    current.host.drawNow();
    const original = requireFixture(
      receipt,
      "skia-desktop-environment.test.ts:1872: expected receipt",
    );
    const result = current.host.replaceFrameTarget({
      ...original.frame,
      surface: { ownership: "supplied", value: original.frame.surface },
    });
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") throw new Error("same identity unexpectedly installed");
    expect(String(result.error)).toContain("requires a distinct surface");
    expect(original.current()).toBe(true);
  } finally {
    current.host.dispose();
    current.surface.dispose();
    current.text.dispose();
    current.scheduler.dispose();
    current.keyboard.dispose();
  }
});

test("post-draw failure releases the exact acquired frame without presentation", async () => {
  const failure = new Error("post-draw failed before native presentation");
  const current = await acquiredHostFixture({
    postDraw: () => {
      throw failure;
    },
  });
  try {
    expect(() => {
      current.host.drawNow();
    }).toThrow(failure);
    expect(current.events).toEqual(["acquire:0", "release:0"]);
    expect(() => {
      current.host.drawNow();
    }).toThrow("disposed");
  } finally {
    current.dispose();
  }
});

test("acquired surface capacity mismatch releases before touching its canvas", async () => {
  const services = serviceFixture();
  const text = new SkiaText(kit, {});
  let releases = 0;
  let canvasReads = 0;
  let presentations = 0;
  const host = await createSkiaDesktopEnvironment({
    kit,
    text: {
      ownership: "owned",
      value: text,
      dispose: () => {
        text.dispose();
      },
    },
    services: { ownership: "supplied", value: services.services },
    presentation: {
      geometry: {
        surfacePixels: { width: 12, height: 8 },
        geometry: { width: 12, height: 8, scale: 1 },
      },
      acquireFrame() {
        const surface = requireFixture(
          kit.MakeSurface(10, 8),
          "skia-desktop-environment.test.ts:1922: expected kit.MakeSurface(10, 8)",
        );
        return {
          surface: {
            width: () => surface.width(),
            height: () => surface.height(),
            getCanvas: () => {
              canvasReads++;
              return surface.getCanvas();
            },
          } as typeof surface,
          present: () => {
            presentations++;
          },
          release: () => {
            releases++;
            surface.dispose();
          },
        };
      },
    },
  });
  try {
    expect(() => {
      host.drawNow();
    }).toThrow("does not match actual surface 10x8");
    expect(releases).toBe(1);
    expect(canvasReads).toBe(0);
    expect(presentations).toBe(0);
  } finally {
    host.dispose();
    services.scheduler.dispose();
    services.keyboard.dispose();
  }
});

test("a question that is asked paints over a popover opened before it and one opened after", async () => {
  const current = await hostFixture();
  const popover = (red: number, green: number) =>
    new TestWidgetNode("popover")
      .layout({
        width: { unit: "px", value: 12 },
        height: { unit: "px", value: 8 },
        zIndex: Z_LAYERS.menu,
      })
      .paint({ background: { rgb: [red, green, 0], opacity: 1 } });
  const mounts = [current.host.environment.mount(popover(255, 0))];
  try {
    const question = new Box()
      .w(6)
      .h(8)
      .background(rgbColor(0, 0, 255));
    mounts.push(current.host.environment.mount(question));
    current.host.renderer.command(current.host.renderer.tree(question.id), {
      type: "window-frame",
      id: question.id,
      command: { type: "set-geometry", geometry: { zIndex: Z_LAYERS.asked } },
    });
    current.scheduler.advance(0);
    expect(pixel(current.surface, 2)).toEqual([0, 0, 255, 255]);
    expect(pixel(current.surface, 9)).toEqual([255, 0, 0, 255]);
    mounts.push(current.host.environment.mount(popover(0, 255)));
    current.scheduler.advance(0);
    expect(pixel(current.surface, 2)).toEqual([0, 0, 255, 255]);
    expect(pixel(current.surface, 9)).toEqual([0, 255, 0, 255]);
  } finally {
    for (const mount of mounts) mount.dispose();
    current.host.dispose();
    await Promise.resolve();
  }
});

test("popover roots receive pointer input as floating surfaces", async () => {
  const current = await hostFixture({ width: 100, height: 80 });
  const popup = new TestWidgetNode("popover").layout({
    width: { unit: "px", value: 50 },
    height: { unit: "px", value: 40 },
  });
  const mounted = current.host.environment.mount(popup);
  try {
    const receipt = requireFixture(
      current.host.inputRoots.snapshot().roots.find((root) => root.rootId === popup.id),
      "skia-desktop-environment.test.ts:1963: expected current.host.inputRoots .snapshot() .roots.find((root) => root.rootId === popup.id)",
    );
    expect(receipt.role).toBe("surface");
    expect(receipt.measure().rect.width).toBe(50);
  } finally {
    mounted.dispose();
    current.host.dispose();
    await Promise.resolve();
  }
});

// ---- Output damage: buffer age and the frames' damage (Task 7) ----

type Receipt = Parameters<NonNullable<SkiaDesktopEnvironmentOptions["postDraw"]>>[0];

/** An acquired-frame host with ONE persistent surface, like the browser's
 *  WebGL backing: it reports `bufferAge` and records every present. Two
 *  roots: a backdrop filling the 100x80 desktop and a 10x10 swatch at
 *  (60, 50). Each `drawSurface` call's frame is recorded. */
async function agedHostFixture(
  options: {
    bufferAge?: 0 | 1;
    postDraw?: SkiaDesktopEnvironmentOptions["postDraw"];
    present?: (damage: OutputDamage, surface: ReturnType<typeof kit.MakeSurface>) => void;
    effects?: boolean;
  } = {},
) {
  const services = serviceFixture();
  const preferenceListeners = new Set<() => void>();
  let palette = themePalette("light");
  const preferences: ReturnType<UiEnvironmentServices["preferences"]["read"]> = {
    get palette() {
      return palette;
    },
    colorScheme: "light",
    reducedMotion: true,
  };
  const text = new SkiaText(kit, {});
  const surface = requireFixture(
    kit.MakeSurface(100, 80),
    "skia-desktop-environment.test.ts:2001: expected kit.MakeSurface(100, 80)",
  );
  const presents: OutputDamage[] = [];
  // Every flush of the surface, with its dirty rect (undefined: all of it).
  const flushes: (readonly number[] | undefined)[] = [];
  const flush = surface.flush.bind(surface);
  surface.flush = (dirtyRect?: readonly [number, number, number, number]) => {
    flushes.push(dirtyRect);
    flush(dirtyRect);
  };
  const host = await createSkiaDesktopEnvironment({
    kit,
    text: {
      ownership: "owned",
      value: text,
      dispose: () => {
        text.dispose();
      },
    },
    services: {
      ownership: "supplied",
      value: {
        ...services.services,
        preferences: {
          read: () => preferences,
          subscribe: (listener) => {
            preferenceListeners.add(listener);
            return () => preferenceListeners.delete(listener);
          },
        },
      },
    },
    ...(options.effects
      ? {
          effects: {
            program: () => ({ delete() {} }),
            buffer: () => ({ delete() {} }),
            draw() {},
          },
        }
      : {}),
    presentation: {
      geometry: {
        surfacePixels: { width: 100, height: 80 },
        geometry: { width: 100, height: 80, scale: 1 },
      },
      acquireFrame() {
        return {
          surface,
          ...(options.bufferAge !== undefined ? { bufferAge: options.bufferAge } : {}),
          present(damage) {
            presents.push(damage);
            options.present?.(damage, surface);
          },
          release() {},
        };
      },
    },
    postDraw: options.postDraw,
  });
  const ages: (SurfaceFrame | undefined)[] = [];
  const drawSurface = host.renderer.drawSurface.bind(host.renderer);
  host.renderer.drawSurface = (target, trees, effects, frame) => {
    ages.push(frame);
    return drawSurface(target, trees, effects, frame);
  };
  const backdrop = new Box()
    .w(100)
    .h(80)
    .background(rgbColor(200, 200, 200));
  const swatch = new Box()
    .w(10)
    .h(10)
    .background(rgbColor(200, 30, 30));
  const mounts = [host.environment.mount(backdrop), host.environment.mount(swatch)];
  host.renderer.command(host.renderer.tree(swatch.id), {
    type: "window-frame",
    id: swatch.id,
    command: { type: "set-geometry", geometry: { left: 60, top: 50 } },
  });
  return {
    ...services,
    host,
    surface,
    text,
    presents,
    flushes,
    ages: () => ages.map((frame) => frame?.bufferAge),
    swatch,
    setPalette(next: ReturnType<typeof themePalette>) {
      palette = next;
      for (const listener of Array.from(preferenceListeners)) listener();
    },
    dispose() {
      for (const mount of mounts) mount.dispose();
      host.dispose();
      surface.dispose();
      services.scheduler.dispose();
      services.keyboard.dispose();
    },
  };
}

function rectsOf(damage: OutputDamage) {
  if (damage.kind !== "rects") throw new Error("expected rects, got full damage");
  return damage.rects;
}

/** The verify oracle's verdicts for frames drawn while it is on. */
function withVerify<T>(run: () => T): { result: T; frames: readonly OutputDamageFrame[] } {
  // The recent-frames ring is module-level and capped; start from empty so a
  // full ring left by an earlier test or file cannot hide this run's frames.
  resetOutputDamageDebug();
  setOutputDamageDebug({ verify: true });
  const before = requireFixture(
    (globalThis as { yoreOutputDamage?: { frames(): OutputDamageFrame[] } }).yoreOutputDamage,
    "skia-desktop-environment.test.ts:2105: expected ( globalThis as { yoreOutputDamage?: { frames(): OutputDamageFrame[] } } ).yoreOutputDamage",
  ).frames().length;
  try {
    const result = run();
    const frames = requireFixture(
      (globalThis as { yoreOutputDamage?: { frames(): OutputDamageFrame[] } }).yoreOutputDamage,
      "skia-desktop-environment.test.ts:2110: expected ( globalThis as { yoreOutputDamage?: { frames(): OutputDamageFrame[] } } ).yoreOutputDamage",
    ).frames();
    return { result, frames: frames.slice(Math.min(before, frames.length)) };
  } finally {
    setOutputDamageDebug({ verify: false });
  }
}

test("first frame is full", async () => {
  const current = await agedHostFixture({ bufferAge: 1 });
  try {
    current.scheduler.advance(16);
    expect(current.ages()).toEqual([0]);
    expect(current.presents).toEqual([FULL_DAMAGE]);
    expect(pixel(current.surface, 2)).toEqual([200, 200, 200, 255]);
    expect(pixel(current.surface, 65, 55)).toEqual([200, 30, 30, 255]);
  } finally {
    current.dispose();
  }
});

test("age-1 host gets only this frame's damage", async () => {
  const current = await agedHostFixture({ bufferAge: 1 });
  try {
    current.scheduler.advance(16);
    current.swatch.background(rgbColor(30, 30, 200));
    const { frames } = withVerify(() => {
      current.scheduler.advance(16);
    });
    expect(current.ages()).toEqual([0, 1]);
    const rects = rectsOf(current.presents[1]);
    expect(rects.length).toBeGreaterThan(0);
    for (const rect of rects) {
      // The swatch's 10x10 box, rounded out and outset for antialiasing.
      expect(rect.left).toBeGreaterThanOrEqual(56);
      expect(rect.top).toBeGreaterThanOrEqual(46);
      expect(rect.right).toBeLessThanOrEqual(74);
      expect(rect.bottom).toBeLessThanOrEqual(64);
    }
    expect(frames.map((frame) => frame.verified)).toEqual(["match"]);
    expect(pixel(current.surface, 65, 55)).toEqual([30, 30, 200, 255]);
    expect(pixel(current.surface, 2)).toEqual([200, 200, 200, 255]);
  } finally {
    current.dispose();
  }
});

test("host without bufferAge is always full", async () => {
  const current = await agedHostFixture();
  try {
    current.scheduler.advance(16);
    current.swatch.background(rgbColor(30, 30, 200));
    current.scheduler.advance(16);
    expect(current.ages()).toEqual([0, 0]);
    expect(current.presents).toEqual([FULL_DAMAGE, FULL_DAMAGE]);
  } finally {
    current.dispose();
  }
});

test("geometry change is full", async () => {
  const current = await agedHostFixture({ bufferAge: 1 });
  try {
    current.scheduler.advance(16);
    current.host.updateGeometry({
      surfacePixels: { width: 100, height: 80 },
      geometry: { width: 90, height: 70, scale: 1 },
    });
    current.scheduler.advance(16);
    current.swatch.background(rgbColor(30, 30, 200));
    current.scheduler.advance(16);
    expect(current.ages()).toEqual([0, 0, 1]);
    expect(current.presents.slice(0, 2)).toEqual([FULL_DAMAGE, FULL_DAMAGE]);
    expect(current.presents[2].kind).toBe("rects");
  } finally {
    current.dispose();
  }
});

test("palette change is full", async () => {
  const current = await agedHostFixture({ bufferAge: 1 });
  try {
    current.scheduler.advance(16);
    current.setPalette(themePalette("dark"));
    current.scheduler.advance(16);
    current.swatch.background(rgbColor(30, 30, 200));
    current.scheduler.advance(16);
    expect(current.ages()).toEqual([0, 0, 1]);
    expect(current.presents[1]).toBe(FULL_DAMAGE);
  } finally {
    current.dispose();
  }
});

test("a font revision change is full", async () => {
  const current = await agedHostFixture({ bufferAge: 1 });
  try {
    current.scheduler.advance(16);
    // A face arriving (or a stack swap) bumps the shaper's font revision.
    await current.text.replaceFontStacks({ mono: ["ui"], code: ["ui"] });
    current.swatch.background(rgbColor(30, 30, 200));
    current.scheduler.advance(16);
    expect(current.ages()).toEqual([0, 0]);
  } finally {
    current.dispose();
  }
});

test("a monospace font change alone makes the next frame full", async () => {
  const current = await agedHostFixture({ bufferAge: 1 });
  // The stack swap normally bumps the shaper's font revision, which is full
  // on its own ("a font revision change is full"). Keep the revision where
  // it is, so only the desktop's own request makes the frame full.
  const replace = current.text.replaceFontStacks.bind(current.text);
  let replaced = 0;
  current.text.replaceFontStacks = () => {
    replaced++;
    return Promise.resolve();
  };
  const revision = current.text.fontRevision;
  try {
    current.scheduler.advance(16);
    current.swatch.background(rgbColor(30, 30, 200));
    current.scheduler.advance(16);
    configureCoreMonoSize(17);
    // The listener swaps the stacks, then asks for the frame.
    await Promise.resolve();
    await Promise.resolve();
    expect(replaced).toBe(1);
    expect(current.text.fontRevision).toBe(revision);
    current.scheduler.advance(16);
    expect(current.ages()).toEqual([0, 1, 0]);
    expect(current.presents.at(-1)).toBe(FULL_DAMAGE);
  } finally {
    configureCoreMonoSize(null);
    current.text.replaceFontStacks = replace;
    current.dispose();
  }
});

test("replaceFrameTarget is full", async () => {
  const frames: SurfaceFrame[] = [];
  const current = await hostFixture({ width: 100, height: 80 });
  const drawSurface = current.host.renderer.drawSurface.bind(current.host.renderer);
  current.host.renderer.drawSurface = (target, trees, effects, frame) => {
    frames.push(requireFixture(frame, "skia-desktop-environment.test.ts:2222: expected frame"));
    return drawSurface(target, trees, effects, frame);
  };
  const backdrop = new Box()
    .w(100)
    .h(80)
    .background(rgbColor(70, 80, 90));
  const swatch = new Box()
    .w(10)
    .h(10)
    .background(rgbColor(200, 30, 30));
  const mounts = [current.host.environment.mount(backdrop), current.host.environment.mount(swatch)];
  const next = frameFixture({ width: 100, height: 80 });
  try {
    current.scheduler.advance(0);
    swatch.background(rgbColor(30, 30, 200));
    current.scheduler.advance(0);
    const installed = current.host.replaceFrameTarget(next.target);
    expect(installed.status).toBe("installed");
    current.scheduler.advance(0);
    swatch.background(rgbColor(30, 200, 30));
    current.scheduler.advance(0);
    expect(frames.map((frame) => frame.bufferAge)).toEqual([0, 1, 0, 1]);
    // The partial frame on the new target is the same as a full compose.
    expect(pixel(next.surface, 2, 2)).toEqual([30, 200, 30, 255]);
    expect(pixel(next.surface, 50, 40)).toEqual([70, 80, 90, 255]);
  } finally {
    for (const mount of mounts) mount.dispose();
    current.host.dispose();
  }
});

test("empty damage skips present but runs postDraw with no damage", async () => {
  const receipts: OutputDamage[] = [];
  const current = await agedHostFixture({
    bufferAge: 1,
    postDraw: (receipt) => receipts.push(receipt.damage),
  });
  try {
    current.scheduler.advance(16);
    // A command that changes nothing drawn still schedules a frame.
    current.host.renderer.command(current.host.renderer.tree(current.swatch.id), {
      type: "window-frame",
      id: current.swatch.id,
      command: { type: "set-geometry", geometry: { left: 60, top: 50 } },
    });
    current.scheduler.advance(16);
    expect(current.ages()).toEqual([0, 1]);
    expect(receipts).toHaveLength(2);
    expect(isEmpty(receipts[1])).toBe(true);
    expect(current.presents).toEqual([FULL_DAMAGE]);
    // The next change is still partial: an empty frame completes like any other.
    current.swatch.background(rgbColor(30, 30, 200));
    current.scheduler.advance(16);
    expect(current.ages()).toEqual([0, 1, 1]);
    expect(current.presents[1].kind).toBe("rects");
  } finally {
    current.dispose();
  }
});

test("postDraw receipt carries the presented damage", async () => {
  const receipts: Receipt[] = [];
  const current = await agedHostFixture({
    bufferAge: 1,
    postDraw: (receipt) => receipts.push(receipt),
  });
  try {
    current.scheduler.advance(16);
    current.swatch.background(rgbColor(30, 30, 200));
    current.scheduler.advance(16);
    expect(receipts.map((receipt) => receipt.damage)).toEqual(current.presents);
    expect(receipts[1].damage).toBe(current.presents[1]);
    expect(receipts[1].damage.kind).toBe("rects");
  } finally {
    current.dispose();
  }
});

test("a static target's receipt reads its latest frame's damage", async () => {
  const receipts: Receipt[] = [];
  const current = await hostFixture({ width: 100, height: 80 }, "owned", (receipt) =>
    receipts.push(receipt),
  );
  const swatch = new Box()
    .w(10)
    .h(10)
    .background(rgbColor(200, 30, 30));
  const backdrop = new Box()
    .w(100)
    .h(80)
    .background(rgbColor(70, 80, 90));
  const mounts = [current.host.environment.mount(backdrop), current.host.environment.mount(swatch)];
  const seen: OutputDamage[] = [];
  try {
    current.scheduler.advance(0);
    seen.push(receipts[0].damage);
    swatch.background(rgbColor(30, 30, 200));
    current.scheduler.advance(0);
    seen.push(receipts[1].damage);
    expect(receipts[1]).toBe(receipts[0]);
    expect(seen[0]).toBe(FULL_DAMAGE);
    expect(seen[1].kind).toBe("rects");
  } finally {
    for (const mount of mounts) mount.dispose();
    current.host.dispose();
  }
});

test("kill switch forces full frames", async () => {
  const current = await agedHostFixture({ bufferAge: 1 });
  let hostSwitch = false;
  const unbind = bindOutputDamageSwitch(() => hostSwitch);
  try {
    current.scheduler.advance(16);
    // A host's own switch (native: YORE_SKIA_OUTPUT_DAMAGE=0), bound.
    hostSwitch = true;
    current.swatch.background(rgbColor(30, 30, 200));
    current.scheduler.advance(16);
    hostSwitch = false;
    const values = new Map<string, string>([["yore.skia.outputDamage", "0"]]);
    const listeners = new Set<(change: StorageChange) => void>();
    const local: KeyValueStorage = {
      get: (key) => values.get(key) ?? null,
      set: (key, value) => void values.set(key, value),
      delete: (key) => {
        values.delete(key);
        for (const listener of listeners) listener({ key, origin: "local" });
      },
      clear: () => {
        values.clear();
      },
      entries: () => [...values],
    };
    const release = bindStorageHost({
      local,
      session: local,
      onLocalChange: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    });
    try {
      current.swatch.background(rgbColor(30, 200, 30));
      current.scheduler.advance(16);
      // The switch is cached; a write in this session takes effect at once.
      local.delete("yore.skia.outputDamage");
      current.swatch.background(rgbColor(200, 200, 30));
      current.scheduler.advance(16);
    } finally {
      release();
    }
    expect(current.ages()).toEqual([0, 0, 0, 1]);
    expect(current.presents.slice(0, 3)).toEqual([FULL_DAMAGE, FULL_DAMAGE, FULL_DAMAGE]);
    expect(current.presents[3].kind).toBe("rects");
  } finally {
    unbind();
    current.dispose();
  }
});

test("screenshotPixels with no damage still returns the frame", async () => {
  // A native screenshot: drawNow(), and the host reads the pixels in present().
  let capture = false;
  let captured: number[] | null = null;
  const current = await agedHostFixture({
    bufferAge: 1,
    present: (_damage, surface) => {
      if (capture) captured = pixel(surface, 65, 55);
    },
  });
  try {
    current.scheduler.advance(16);
    current.swatch.background(rgbColor(30, 30, 200));
    current.scheduler.advance(16);
    capture = true;
    current.host.drawNow(); // Nothing changed since the last frame.
    expect(current.ages()).toEqual([0, 1, 1]);
    expect(current.presents.at(-1)).toBe(FULL_DAMAGE);
    expect(
      requireFixture(captured, "skia-desktop-environment.test.ts:2387: expected captured"),
    ).toEqual([30, 30, 200, 255]);
  } finally {
    current.dispose();
  }
});

test("the profiler notes a drawNow frame as what it presented: all of it", async () => {
  const current = await agedHostFixture({ bufferAge: 1 });
  try {
    current.scheduler.advance(16);
    current.swatch.background(rgbColor(30, 30, 200));
    current.scheduler.advance(16);
    skiaFrameProfiler.reset();
    skiaFrameProfiler.enabled = true;
    // Nothing changed: the compose draws nothing new, but the frame hands
    // the host the whole surface, and the profiler records that.
    current.host.drawNow();
    const [sample] = skiaFrameProfiler.frames();
    expect(current.ages().at(-1)).toBe(1);
    expect(current.presents.at(-1)).toBe(FULL_DAMAGE);
    expect(requireFixture(sample, "Expected sampled frame").damage).toEqual({
      rects: 1,
      fraction: 1,
      bufferAge: 1,
    });
  } finally {
    skiaFrameProfiler.enabled = false;
    skiaFrameProfiler.reset();
    current.dispose();
  }
});

test("a composed frame that was not presented makes the next frame full", async () => {
  const current = await agedHostFixture({ bufferAge: 1 });
  try {
    current.scheduler.advance(16);
    const drawSurface = current.host.renderer.drawSurface.bind(current.host.renderer);
    let retire = true;
    current.host.renderer.drawSurface = (target, trees, effects, frame) => {
      const result = drawSurface(target, trees, effects, frame);
      if (!retire) return result;
      retire = false;
      // A frame-end patch retired a root after compose.
      return { drawn: false, damage: FULL_DAMAGE };
    };
    current.swatch.background(rgbColor(30, 30, 200));
    current.scheduler.advance(16);
    current.scheduler.advance(16);
    expect(current.ages()).toEqual([0, 1, 0]);
    expect(current.presents).toEqual([FULL_DAMAGE, FULL_DAMAGE]);
  } finally {
    current.dispose();
  }
});

test("the desktop cube presents full while it runs and the frame after it draws full", async () => {
  const current = await agedHostFixture({ bufferAge: 1, effects: true });
  try {
    current.scheduler.advance(16);
    let advanced = 0;
    const turned = desktopEffects().cube(1, () => void advanced++);
    // At reduced motion the cube takes two frames (capture and advance, then
    // capture, turn and finish); the frame after it ends repaints the desktop.
    current.scheduler.advance(16);
    current.scheduler.advance(16);
    expect(await turned).toBe(true);
    expect(advanced).toBe(1);
    current.scheduler.advance(16);
    expect(current.ages()).toEqual([0, 0, 0, 0]);
    expect(current.presents).toEqual([FULL_DAMAGE, FULL_DAMAGE, FULL_DAMAGE, FULL_DAMAGE]);
    // The cube cleared the surface; the frame after recomposed all of it.
    expect(pixel(current.surface, 2)).toEqual([200, 200, 200, 255]);
    expect(pixel(current.surface, 65, 55)).toEqual([200, 30, 30, 255]);
    // Then partial frames come back.
    current.swatch.background(rgbColor(30, 30, 200));
    const { frames } = withVerify(() => {
      current.scheduler.advance(16);
    });
    expect(current.ages().at(-1)).toBe(1);
    expect(
      requireFixture(
        current.presents.at(-1),
        "skia-desktop-environment.test.ts:2438: expected current.presents.at(-1)",
      ).kind,
    ).toBe("rects");
    expect(frames.map((frame) => frame.verified)).toEqual(["match"]);
  } finally {
    current.dispose();
  }
});

test("a cube queued while the frame draws presents that frame in full", async () => {
  const current = await agedHostFixture({ bufferAge: 1, effects: true });
  try {
    current.scheduler.advance(16);
    const drawSurface = current.host.renderer.drawSurface.bind(current.host.renderer);
    let turned: Promise<boolean> | undefined;
    current.host.renderer.drawSurface = (target, trees, effects, frame) => {
      const result = drawSurface(target, trees, effects, frame);
      // An observation callback asks for a desktop switch.
      turned ??= desktopEffects().cube(1, () => {});
      return result;
    };
    current.swatch.background(rgbColor(30, 30, 200));
    current.flushes.length = 0;
    current.scheduler.advance(16);
    expect(current.ages()).toEqual([0, 1]);
    expect(current.presents).toEqual([FULL_DAMAGE, FULL_DAMAGE]);
    // The renderer flushed only the swatch; the cube painted over everything
    // after it, so the frame's last flush covers the whole surface.
    expect(current.flushes.length).toBeGreaterThan(1);
    expect(current.flushes[0]).toBeDefined();
    expect(current.flushes.at(-1)).toBeUndefined();
    for (let i = 0; i < 3; i++) current.scheduler.advance(16);
    expect(
      await requireFixture(turned, "skia-desktop-environment.test.ts:2468: expected turned"),
    ).toBe(true);
  } finally {
    current.dispose();
  }
});
