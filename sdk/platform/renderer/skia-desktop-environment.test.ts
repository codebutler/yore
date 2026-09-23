import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import init from "../../../vendor/canvaskit/canvaskit.cjs";
import { createSemanticGroupScope } from "../../gui/semantic-group-scope.ts";
import { recordingEnvironment } from "../../gui/test-environment.ts";
import { WidgetNode } from "../../gui/widget-kernel.ts";
import { Box } from "../../gui/widgets/box.ts";
import { Progress } from "../../gui/widgets/progress.ts";
import { UiKeyboard } from "../ui-keyboard.ts";
import type { UiEnvironmentServices } from "../ui-environment.ts";
import { ManualUiScheduler } from "../ui-scheduler.ts";
import { themePalette } from "../theme-palette.ts";
import {
  createSkiaDesktopEnvironment,
  type SkiaDesktopEnvironmentOptions,
} from "./skia-desktop-environment.ts";
import { SkiaText } from "./skia-text.ts";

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
    readonly geometryRead?: () => void;
    readonly preferencesRead?: () => void;
    readonly preferencesSubscribe?: () => void;
    readonly geometryDispose?: () => void;
    readonly fontReady?: (roles: readonly ("ui" | "mono" | "display")[]) => Promise<void>;
  } = {},
) {
  const scheduler = new ManualUiScheduler();
  const keyboard = new UiKeyboard();
  let geometry = {
    width: options.width ?? 12,
    height: options.height ?? 8,
    scale: options.scale ?? 1,
  };
  const geometryListeners = new Set<() => void>();
  let geometryDisposals = 0;
  const services: UiEnvironmentServices = {
    geometry: {
      read: () => {
        options.geometryRead?.();
        return geometry;
      },
      subscribe: (listener) => {
        geometryListeners.add(listener);
        return () => {
          if (!geometryListeners.delete(listener)) return;
          geometryDisposals++;
          options.geometryDispose?.();
        };
      },
    },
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
    keyboard,
    assets: { read: async () => new Uint8Array() },
    fonts: { ready: options.fontReady ?? (async () => {}) },
  };
  return {
    services,
    scheduler,
    keyboard,
    setGeometry(next: typeof geometry) {
      geometry = next;
      for (const listener of geometryListeners) listener();
    },
    geometrySubscriptions: () => geometryListeners.size,
    geometryDisposals: () => geometryDisposals,
  };
}

async function hostFixture(
  serviceOptions: Parameters<typeof serviceFixture>[0] = {},
  ownership: "owned" | "supplied" = "owned",
) {
  const serviceHost = serviceFixture(serviceOptions);
  const surfaceWidth =
    serviceOptions.surfacePixelWidth ??
    Math.ceil((serviceOptions.width ?? 12) * (serviceOptions.scale ?? 1));
  const surfaceHeight =
    serviceOptions.surfacePixelHeight ??
    Math.ceil((serviceOptions.height ?? 8) * (serviceOptions.scale ?? 1));
  const surface = kit.MakeSurface(surfaceWidth, surfaceHeight)!;
  let surfaceReads = 0;
  const hostSurface = {
    getCanvas: () => {
      surfaceReads++;
      return surface.getCanvas();
    },
    flush: () => surface.flush(),
  } as unknown as typeof surface;
  const text = new SkiaText(kit, {});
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
    surface: resource(hostSurface, "surface", () => surface.dispose()),
    surfacePixels: { width: surfaceWidth, height: surfaceHeight },
    text: resource(text, "text", () => text.dispose()),
    services: resource(serviceHost.services, "services", () => {
      serviceHost.scheduler.dispose();
      serviceHost.keyboard.dispose();
    }),
  };
  const host = await createSkiaDesktopEnvironment(options);
  return { ...serviceHost, surface, text, disposed, host, surfaceReads: () => surfaceReads };
}

function pixel(surface: ReturnType<typeof kit.MakeSurface>, x: number, y = 4) {
  const image = surface!.makeImageSnapshot();
  try {
    return Array.from(
      image.readPixels(x, y, {
        width: 1,
        height: 1,
        colorType: kit.ColorType.RGBA_8888,
        alphaType: kit.AlphaType.Unpremul,
        colorSpace: kit.ColorSpace.SRGB,
      })!,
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
    .bg({ rgb: [255, 0, 0], opacity: 1 });
  const upper = new Box()
    .w(8)
    .h(8)
    .bg({ rgb: [0, 0, 255], opacity: 1 });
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
      { app: "calc", startClosed: true },
      { app: "calc", userClosed: true },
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
          classNames: "",
          startClosed: false,
        },
      },
    });
    expect(tree.identity).toEqual({ app: "calc", instanceKey: 2 });

    let nested = false;
    root.onWindowFrameEvent((event) => {
      if (event.event.type !== "geometry-settled" || nested) return;
      nested = true;
      current.host.renderer.command(tree, {
        type: "window-frame",
        id: root.id,
        command: { type: "set-geometry", geometry: { zIndex: 7 } },
      });
    });
    current.host.renderer.command(tree, {
      type: "window-frame",
      id: root.id,
      command: { type: "set-geometry", geometry: { left: 2, zIndex: 3 } },
    });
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
        geometry: { left: 2, zIndex: 7 },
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
  let replacementMount: ReturnType<typeof current.host.environment.mount> | null = null;
  duringRead = () => {
    duringRead = null;
    firstMount.dispose();
    replacementMount = current.host.environment.mount(
      new Box()
        .w(12)
        .h(8)
        .bg({ rgb: [30, 60, 90], opacity: 1 }),
    );
  };
  try {
    expect(() => current.scheduler.advance(0)).toThrow(
      "composition changed during frame observation",
    );
    expect(current.host.rootCount).toBe(1);
    expect(current.scheduler.pending).toBe(1);
    current.scheduler.advance(0);
    expect(pixel(current.surface, 1)).toEqual([30, 60, 90, 255]);
    expect(current.scheduler.pending).toBe(0);
  } finally {
    replacementMount?.dispose();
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
    expect(() => current.scheduler.advance(0)).toThrow(
      "composition changed during frame observation",
    );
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
    expect(() => recursive.scheduler.advance(0)).toThrow("drawing is already in progress");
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
  expect(() => disposed.scheduler.advance(0)).toThrow("environment is disposed");
  expect(disposed.surfaceReads()).toBe(0);
  expect(disposed.disposed).toEqual(["surface", "text", "services"]);
  disposed.host.dispose();
});

test("empty-surface target getter disposal aborts before native access", async () => {
  const current = serviceFixture();
  const surface = kit.MakeSurface(12, 8)!;
  const text = new SkiaText(kit, {});
  let canvasReads = 0;
  const proxy = {
    getCanvas: () => {
      canvasReads++;
      return surface.getCanvas();
    },
    flush: () => surface.flush(),
  } as unknown as typeof surface;
  let trigger = false;
  let host!: Awaited<ReturnType<typeof createSkiaDesktopEnvironment>>;
  const retired: string[] = [];
  host = await createSkiaDesktopEnvironment({
    kit,
    surface: {
      ownership: "owned",
      get value() {
        if (trigger) host.dispose();
        return proxy;
      },
      dispose: () => {
        retired.push("surface");
        surface.dispose();
      },
    },
    surfacePixels: { width: 12, height: 8 },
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
      value: current.services,
      dispose: () => {
        retired.push("services");
        current.scheduler.dispose();
        current.keyboard.dispose();
      },
    },
  });
  trigger = true;
  expect(() => host.drawNow()).toThrow("environment is disposed");
  expect(canvasReads).toBe(0);
  expect(retired).toEqual(["surface", "text", "services"]);
});

test("geometry subscriptions commit fitting viewport/scale changes and reject fixed-surface overflow", async () => {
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
    .bg({ rgb: [12, 34, 56], opacity: 1 });
  const mount = current.host.environment.mount(root);
  const tree = current.host.renderer.tree(root.id);
  try {
    expect(current.geometrySubscriptions()).toBe(1);
    current.scheduler.advance(0);
    const beforeReads = current.surfaceReads();
    expect(tree.rect(root.id)).toMatchObject({ width: 12, height: 8 });

    current.setGeometry({ width: 10, height: 8, scale: 2 });
    expect(current.scheduler.pending).toBe(1);
    expect(tree.rect(root.id)).toMatchObject({ width: 10, height: 8 });
    current.scheduler.advance(0);
    expect(current.surfaceReads()).toBe(beforeReads + 1);
    expect(pixel(current.surface, 19)).toEqual([12, 34, 56, 255]);
    expect(pixel(current.surface, 21)).toEqual([...themePalette("light").background.rgb, 255]);

    expect(() => current.setGeometry({ width: 13, height: 8, scale: 2 })).toThrow(
      "requires 26x16 pixels; fixed surface capacity is 24x16",
    );
    expect(tree.rect(root.id)).toMatchObject({ width: 10, height: 8 });
    expect(current.scheduler.pending).toBe(0);
  } finally {
    mount.dispose();
    current.host.dispose();
  }
  expect(current.geometrySubscriptions()).toBe(0);
  expect(current.geometryDisposals()).toBe(1);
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

test("font/setup failure unwinds every owned resource while supplied resources survive disposal", async () => {
  const roles: string[][] = [];
  const failedServices = serviceFixture({
    fontReady: async (required) => {
      roles.push([...required]);
    },
    preferencesSubscribe: () => {
      throw new Error("subscription failed");
    },
  });
  const failedSurface = kit.MakeSurface(12, 8)!;
  const failedText = new SkiaText(kit, {});
  const disposed: string[] = [];
  await expect(
    createSkiaDesktopEnvironment({
      kit,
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
  expect(() => reusable.host.environment.mount(new WidgetNode("web-view"))).toThrow(
    "rejected initial-snapshot widget",
  );
  expect(reusable.host.rootCount).toBe(0);
  expect(reusable.scheduler.pending).toBe(0);
  const accepted = reusable.host.environment.mount(new Box().w(2).h(2));
  expect(reusable.host.rootCount).toBe(1);
  accepted.dispose();
  reusable.host.dispose();

  const services = serviceFixture({ width: 4, height: 4 });
  const surface = kit.MakeSurface(4, 4)!;
  const text = new SkiaText(kit, {});
  const retired: string[] = [];
  const host = await createSkiaDesktopEnvironment({
    kit,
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
  expect(() => host.dispose()).toThrow(AggregateError);
  expect(retired).toEqual(["surface", "text", "services"]);
  expect(() => host.dispose()).not.toThrow();
  expect(retired).toEqual(["surface", "text", "services"]);
});
