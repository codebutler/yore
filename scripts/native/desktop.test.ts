import { required as strictFixture } from "../../sdk/std/testing/required.ts";
import { promiseFrom } from "../../sdk/std/promise.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { createAppearancePreferences } from "../../sdk/system/appearance/internal/preferences.ts";
import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createNativeIdentity, createNativeStorage, checkoutAssets } from "./desktop.ts";

test("a startup failure arriving during shutdown still rejects closed with its exact value", async () => {
  const { createNativeDesktopLifetime } = await import("./desktop.ts");
  let finish!: () => void;
  let entered!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const lifetime = createNativeDesktopLifetime(
    [
      async () => {
        entered();
        await pending;
      },
    ],
    new Set(),
  );
  const closing = lifetime.dispose();
  await reached;
  expect(lifetime.fail(undefined)).toBe(closing);
  finish();
  expect(
    await closing.then(
      () => "success",
      (error: unknown) => error,
    ),
  ).toBeUndefined();
  expect(
    await lifetime.closed.then(
      () => "success",
      (error: unknown) => error,
    ),
  ).toBeUndefined();
});

test("native preferences persist independently of session state and notify actual changes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-native-storage-"));
  const owner = createNativeStorage(directory);
  try {
    const changes: (string | null)[] = [];
    const stop = owner.onLocalChange(({ key }) => changes.push(key));
    owner.local.set("theme", "dark");
    owner.local.set("theme", "dark");
    owner.session.set("temporary", "yes");
    expect(changes).toEqual(["theme"]);
    expect(owner.local.entries()).toEqual([["theme", "dark"]]);
    owner.dispose();
    owner.dispose();
    stop();
    expect(() => owner.local.get("theme")).toThrow("disposed");
    const reopened = createNativeStorage(directory);
    try {
      expect(reopened.local.get("theme")).toBe("dark");
      expect(reopened.session.entries().length).toBe(0);
    } finally {
      reopened.dispose();
    }
  } finally {
    owner.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("native identity roundtrip preserves key byte view, nested preferences and separate neighbor settings", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-native-identity-"));
  const owner = createNativeIdentity(directory);
  try {
    const keyStorage = new Uint8Array(40).fill(17);
    const record = {
      nostrPrivKey: keyStorage.subarray(4, 36),
      nostrPubkey: "ab".repeat(32),
      screenName: "Native",
      prefs: {
        nested: {
          disabled: false,
          optional: undefined,
          bytes: new Uint8Array([9, 8]),
          values: [null, 3],
        },
      },
    };
    const original = structuredClone(record);
    expect(await owner.getIdentity()).toBeNull();
    await owner.setIdentity(record);
    record.nostrPrivKey.fill(0);
    record.prefs.nested.bytes.fill(0);
    expect(await owner.getIdentity()).toEqual(original);
    const neighbors = {
      pubkey: record.nostrPubkey,
      hostname: "test-host",
      sharedPaths: ["/Home/Public"],
      sharingEnabled: false,
    };
    await owner.writeNeighborIdentity(neighbors);
    owner.dispose();
    {
      expect(owner.getIdentity()).rejects.toThrow("disposed");
      await Promise.resolve();
    }
    const reopened = createNativeIdentity(directory);
    try {
      const restored = required(await reopened.getIdentity(), "scripts/native/desktop.test.ts:109");
      expect(restored).toEqual(original);
      expect(restored.nostrPrivKey).toBeInstanceOf(Uint8Array);
      expect(restored.nostrPrivKey.byteLength).toBe(32);
      expect(await reopened.readNeighborIdentity()).toEqual(neighbors);
      restored.nostrPrivKey.fill(1);
      expect(await reopened.getIdentity()).toEqual(original);
    } finally {
      reopened.dispose();
    }
  } finally {
    owner.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("native checkout asset reads honor containment and cancellation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-native-assets-"));
  try {
    await writeFile(join(directory, "asset.txt"), "direct checkout");
    const requests: string[] = [];
    const assets = checkoutAssets(directory, (url) => {
      return promiseFrom(() => {
        requests.push(url);
        return url.endsWith("/thumb.png")
          ? new Response(new Uint8Array([7, 8, 9]))
          : new Response("missing", { status: 404 });
      });
    });
    expect(new TextDecoder().decode(await assets.read("/asset.txt"))).toBe("direct checkout");
    expect(
      new TextDecoder().decode(await assets.read(pathToFileURL(join(directory, "asset.txt")).href)),
    ).toBe("direct checkout");
    {
      expect(assets.read(pathToFileURL(join(tmpdir(), "outside.txt")).href)).rejects.toThrow(
        "outside checkout",
      );
      await Promise.resolve();
    }
    {
      expect(assets.read("../escape")).rejects.toThrow("outside checkout");
      await Promise.resolve();
    }
    {
      expect(assets.read("ftp://example.com/file")).rejects.toThrow("outside checkout");
      await Promise.resolve();
    }
    // A data: URL carries its bytes, percent-encoded or base64.
    expect(
      new TextDecoder().decode(await assets.read("data:image/svg+xml;utf8,%3Csvg%2F%3E")),
    ).toBe("<svg/>");
    expect([...(await assets.read("data:application/octet-stream;base64,AP8R"))]).toEqual([
      0, 255, 17,
    ]);
    // A remote image is fetched, as a browser's <img> loads it.
    expect([...(await assets.read("https://example.test/thumb.png"))]).toEqual([7, 8, 9]);
    {
      expect(assets.read("https://example.test/gone.png")).rejects.toThrow("404");
      await Promise.resolve();
    }
    expect(requests).toEqual(["https://example.test/thumb.png", "https://example.test/gone.png"]);
    const cancellation = new AbortController();
    cancellation.abort(new Error("test cancelled"));
    {
      expect(assets.read("asset.txt", cancellation.signal)).rejects.toThrow("test cancelled");
      await Promise.resolve();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

const gpuTest =
  process.env.YORE_SKIA_FFI_LIBRARY && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;
gpuTest(
  "native host capabilities drive paired shared renderer frames without idle redraw",
  async () => {
    const { createNativeRenderer, nativeControlBounds } = await import("./desktop.ts");
    const { decodeNativeDesktopPng } = await import("../../sdk/platform/native/desktop-image.ts");
    const { themePalette } = await import("../../sdk/platform/theme-palette.ts");
    const { Box } = await import("../../sdk/gui/internal/widgets/box.ts");
    const { Button } = await import("../../sdk/gui/internal/widgets/button.ts");
    const { fileURLToPath } = await import("node:url");
    const options = {
      library: required(process.env.YORE_SKIA_FFI_LIBRARY, "scripts/native/desktop.test.ts:176"),
      repository: fileURLToPath(new URL("../../", import.meta.url)),
      preferences: {
        read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      links: {
        open: () => {
          throw new Error("No link opener in renderer test");
        },
      },
    } satisfies Parameters<typeof createNativeRenderer>[0];
    for (const step of ["read", "subscribe"] as const) {
      {
        expect(
          createNativeRenderer({
            ...options,
            preferences: {
              ...options.preferences,
              [step]: () => {
                throw new Error(`injected preferences ${step}`);
              },
            },
          }),
        ).rejects.toThrow(`injected preferences ${step}`);
        await Promise.resolve();
      }
    }
    const host = await createNativeRenderer(options);
    try {
      const root = new Box()
        .w(180)
        .h(100)
        .controlId("host-test-root")
        .child(new Button("Native GPU"));
      const mount = host.host.environment.mount(root);
      host.scheduler.advance(16);
      await Bun.sleep(30);
      const first = host.window.poll().submitted;
      expect(first).toBeGreaterThan(0);
      expect(nativeControlBounds(host.host, "host-test-root")?.width).toBe(180);
      expect(nativeControlBounds(host.host, "missing")).toBeNull();
      host.scheduler.advance(16);
      expect(host.window.poll().submitted).toBe(first);
      root.w(200);
      host.scheduler.advance(16);
      expect(host.window.poll().submitted).toBe(first + 1);
      await Bun.sleep(30);
      host.window.poll();
      const resources = host.native.resources;
      const png = host.screenshot();
      expect(Array.from(png.subarray(0, 8))).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      const header = new DataView(png.buffer, png.byteOffset, png.byteLength);
      const width = header.getUint32(16);
      const height = header.getUint32(20);
      const decoded = decodeNativeDesktopPng(host.native.kit, png, width, height);
      expect(decoded.data.length).toBe(width * height * 4);
      const raw = host.screenshotPixels();
      expect({ width: raw.width, height: raw.height }).toEqual({ width, height });
      expect(raw.data.every((value, index) => value === decoded.data[index])).toBe(true);
      expect(() => decodeNativeDesktopPng(host.native.kit, png, width + 1, height)).toThrow(
        "Remote frame size mismatch",
      );
      expect(host.native.resources).toBe(resources);
      mount.dispose();
      expect(nativeControlBounds(host.host, "host-test-root")).toBeNull();
    } finally {
      await host.dispose();
      await host.dispose();
    }
    expect(host.native.resources).toBe(0);
  },
);

test("native pump failure rejects closed only after awaited shutdown and preserves its identity", async () => {
  const { createNativeDesktopLifetime } = await import("./desktop.ts");
  const failure = new Error("injected native pump failure");
  let release!: () => void;
  let entered!: () => void;
  const cleanupEntered = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const cleanupBlocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const order: string[] = [];
  const lifetime = createNativeDesktopLifetime(
    [
      () => {
        order.push("host released");
      },
      async () => {
        order.push("app saving");
        entered();
        await cleanupBlocked;
        order.push("app saved");
      },
    ],
    new Set([
      () => {
        order.push("suspend");
      },
    ]),
  );
  let ticks = 0;
  let settled = false;
  const result = lifetime.closed.catch((error: unknown) => {
    settled = true;
    return error;
  });
  lifetime.startPump(() => {
    ticks++;
    throw failure;
  });
  await cleanupEntered;
  try {
    expect(lifetime.active).toBe(false);
    expect(settled).toBe(false);
    expect(order).toEqual(["suspend", "app saving"]);
    await Bun.sleep(12);
    expect(ticks).toBe(1);
  } finally {
    release();
  }
  expect(await result).toBe(failure);
  expect(order).toEqual(["suspend", "app saving", "app saved", "host released"]);
  {
    expect(lifetime.dispose()).rejects.toBe(failure);
    await Promise.resolve();
  }
  expect(() => {
    lifetime.startPump(() => {});
  }).toThrow("cannot start");
});

test("native pump and cleanup failures both survive shutdown while later cleanup still runs", async () => {
  const { createNativeDesktopLifetime } = await import("./desktop.ts");
  const pumpError = new Error("pump");
  const cleanupError = new Error("cleanup");
  const order: string[] = [];
  const lifetime = createNativeDesktopLifetime(
    [
      () => {
        order.push("host released");
      },
      async () => {
        await Promise.resolve();
        throw cleanupError;
      },
    ],
    new Set(),
  );
  const result = lifetime.closed.catch((error: unknown) => error);
  lifetime.startPump(() => {
    throw pumpError;
  });
  const failure = await result;
  expect(failure).toBeInstanceOf(AggregateError);
  if (!(failure instanceof AggregateError)) throw new Error("Expected aggregated cleanup failure");
  expect(failure.errors).toEqual([pumpError, cleanupError]);
  expect(order).toEqual(["host released"]);
  expect(lifetime.active).toBe(false);
});

test("native normal close awaits cleanup, resolves closed and is idempotent under reentry", async () => {
  const { createNativeDesktopLifetime } = await import("./desktop.ts");
  let ticks = 0;
  let closed = false;
  const lifetime = createNativeDesktopLifetime(
    [
      async () => {
        expect(lifetime.dispose()).toBe(closing);
        await Promise.resolve();
        closed = true;
      },
    ],
    new Set(),
  );
  lifetime.startPump(() => {
    ticks++;
  });
  const closing = lifetime.dispose();
  expect(lifetime.dispose()).toBe(closing);
  await lifetime.closed;
  expect(closed).toBe(true);
  expect(ticks).toBe(0);
  expect(lifetime.active).toBe(false);
});

test("native paint preference reads avoid I/O and update exactly on OS or accent changes", async () => {
  const { themePalette } = await import("../../sdk/platform/theme-palette.ts");
  const directory = await mkdtemp(join(tmpdir(), "yore-native-preferences-"));
  const storage = createNativeStorage(directory);
  let reads = 0;
  const getItem = storage.local.get.bind(storage.local);
  storage.local.get = (key) => {
    reads++;
    return getItem(key);
  };
  const preferences = createAppearancePreferences(storage, { dark: false, reducedMotion: false });
  try {
    const initial = preferences.read();
    expect(initial).toEqual({
      accent: "blue",
      palette: themePalette("light", "blue"),
      colorScheme: "light",
      reducedMotion: false,
      textCaretStyle: "block",
    });
    expect(
      Array.from({ length: 1000 }, () => preferences.read()).every((value) => value === initial),
    ).toBe(true);
    expect(reads).toBe(3);
    const changes: unknown[] = [];
    const stop = preferences.subscribe(() => changes.push(preferences.read()));
    preferences.updateOs({ dark: false, reducedMotion: false });
    storage.local.set("unrelated", "ignored");
    expect(reads).toBe(3);
    expect(changes).toHaveLength(0);
    preferences.updateOs({ dark: true, reducedMotion: true });
    expect(reads).toBe(3);
    expect(preferences.read()).toEqual({
      accent: "blue",
      palette: themePalette("dark", "blue"),
      colorScheme: "dark",
      reducedMotion: true,
      textCaretStyle: "block",
    });
    storage.local.set("yore.accent", "purple");
    expect(reads).toBe(4);
    expect(preferences.read().palette).toEqual(themePalette("dark", "purple"));
    storage.local.set("yore.accent", "purple");
    expect(changes).toHaveLength(2);
    storage.local.clear();
    expect(preferences.read().palette).toEqual(themePalette("dark", "blue"));
    expect(changes).toHaveLength(3);
    storage.local.set("yore.accent", "purple");
    storage.local.delete("yore.accent");
    expect(preferences.read().palette).toEqual(themePalette("dark", "blue"));
    expect(changes).toHaveLength(5);
    storage.local.set("yore.accent", "not-an-accent");
    expect(changes).toHaveLength(5);
    stop();
    storage.local.set("yore.accent", "purple");
    expect(changes).toHaveLength(5);
    preferences.dispose();
    const before = reads;
    storage.local.clear();
    expect(reads).toBe(before);
    expect(() => preferences.read()).toThrow("disposed");
  } finally {
    preferences.dispose();
    storage.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("native color scheme choice applies immediately and persists in the profile", async () => {
  const { themePalette } = await import("../../sdk/platform/theme-palette.ts");
  const directory = await mkdtemp(join(tmpdir(), "yore-native-color-scheme-"));
  const storage = createNativeStorage(directory);
  const preferences = createAppearancePreferences(storage, { dark: false, reducedMotion: false });
  try {
    expect(preferences.read().colorScheme).toBe("light");
    storage.local.set("yore.colorScheme", "dark");
    expect(preferences.read().colorScheme).toBe("dark");
    expect(preferences.read().palette).toEqual(themePalette("dark"));
    preferences.updateOs({ dark: true, reducedMotion: false });
    preferences.updateOs({ dark: false, reducedMotion: false });
    expect(preferences.read().colorScheme).toBe("dark");
    preferences.dispose();
    const reopened = createAppearancePreferences(storage, { dark: false, reducedMotion: false });
    try {
      expect(reopened.read().colorScheme).toBe("dark");
      storage.local.set("yore.colorScheme", "automatic");
      expect(reopened.read().colorScheme).toBe("light");
      reopened.updateOs({ dark: true, reducedMotion: false });
      expect(reopened.read().colorScheme).toBe("dark");
    } finally {
      reopened.dispose();
    }
  } finally {
    preferences.dispose();
    storage.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

test("native preference notification snapshots survive subscriber reentry and disposal", async () => {
  const directory = await mkdtemp(join(tmpdir(), "yore-native-preference-reentry-"));
  const storage = createNativeStorage(directory);
  const preferences = createAppearancePreferences(storage, { dark: true, reducedMotion: false });
  const calls: string[] = [];
  try {
    const stop = preferences.subscribe(() => {
      calls.push("first");
      preferences.subscribe(() => {
        calls.push("later");
      });
    });
    storage.local.set("yore.accent", "purple");
    expect(calls).toEqual(["first"]);
    stop();
    preferences.updateOs({ dark: true, reducedMotion: true });
    expect(calls).toEqual(["first", "later"]);
    preferences.subscribe(() => {
      calls.push("dispose");
      preferences.dispose();
    });
    preferences.subscribe(() => {
      calls.push("must not run");
    });
    storage.local.clear();
    expect(calls).toEqual(["first", "later", "later", "dispose"]);
    storage.local.set("yore.accent", "purple");
    expect(calls).toHaveLength(4);
    expect(() => {
      preferences.updateOs({ dark: false, reducedMotion: false });
    }).toThrow("disposed");
  } finally {
    preferences.dispose();
    storage.dispose();
    await rm(directory, { recursive: true, force: true });
  }
});

gpuTest(
  "a lost GPU device leaves frames unavailable, logs once and spins no retry",
  async () => {
    const { createNativeRenderer } = await import("./desktop.ts");
    const { NativeSkiaDeviceLost } = await import("../../sdk/platform/native/skia/ffi.ts");
    const { fileURLToPath } = await import("node:url");
    const { themePalette } = await import("../../sdk/platform/theme-palette.ts");
    const { Box } = await import("../../sdk/gui/internal/widgets/box.ts");
    const host = await createNativeRenderer({
      library: strictFixture(
        process.env.YORE_SKIA_FFI_LIBRARY,
        "expected process.env.YORE_SKIA_FFI_LIBRARY",
      ),
      preferences: {
        read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      links: { open() {} },
      repository: fileURLToPath(new URL("../../", import.meta.url)),
    });
    const logged: string[] = [];
    const error = console.error;
    console.error = (...args: unknown[]) => void logged.push(String(args[0]));
    const acquire = host.window.acquireFrame.bind(host.window);
    try {
      const root = new Box().w(120).h(80);
      const mount = host.host.environment.mount(root);
      host.scheduler.advance(16);
      await Bun.sleep(30);
      const submitted = host.window.poll().submitted;
      expect(submitted).toBeGreaterThan(0);
      // The device goes while a frame is out: its present fails.
      let acquires = 0;
      let lostAtAcquire = false;
      host.window.acquireFrame = (geometry) => {
        acquires++;
        if (lostAtAcquire) throw new NativeSkiaDeviceLost("GPU context lost");
        const frame = acquire(geometry);
        return {
          ...frame,
          present() {
            throw new NativeSkiaDeviceLost("GPU context lost");
          },
        };
      };
      root.w(110);
      expect(() => {
        host.scheduler.advance(16);
      }).not.toThrow();
      expect(acquires).toBe(1);
      // Every later acquire fails too: the frame is unavailable, not an error.
      lostAtAcquire = true;
      root.w(100);
      expect(() => {
        host.scheduler.advance(16);
      }).not.toThrow();
      expect(() => {
        host.host.drawNow();
      }).not.toThrow();
      expect(acquires).toBe(3);
      // Said once, for both.
      expect(logged.filter((line) => line.startsWith("[native-gpu]"))).toHaveLength(1);
      // Nothing retries on its own: no frame is scheduled, and the pump's
      // retry (an unshown frame, a geometry race) has nothing to retry.
      expect(host.scheduler.pending).toBe(0);
      for (let i = 0; i < 10; i++) host.retryFrame();
      expect(acquires).toBe(3);
      expect(host.window.poll().submitted).toBe(submitted);
      mount.dispose();
    } finally {
      host.window.acquireFrame = acquire;
      console.error = error;
      await host.dispose();
    }
  },
  30_000,
);

gpuTest(
  "native resize races drop stale receipts and retry without retiring the desktop",
  async () => {
    const { createNativeRenderer } = await import("./desktop.ts");
    const { fileURLToPath } = await import("node:url");
    const { themePalette } = await import("../../sdk/platform/theme-palette.ts");
    const host = await createNativeRenderer({
      library: required(process.env.YORE_SKIA_FFI_LIBRARY, "scripts/native/desktop.test.ts:496"),
      preferences: {
        read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion: true }),
        subscribe: () => () => {},
      },
      links: { open() {} },
      repository: fileURLToPath(new URL("../../", import.meta.url)),
    });
    try {
      const initial = host.window.poll();
      host.window.resize(900, 650);
      // The desktop still has the old geometry, as when an OS event is pumped
      // inside acquisition after the outer desktop pump's size check.
      expect(() => {
        host.host.drawNow();
      }).not.toThrow();
      expect(host.window.poll().submitted).toBe(initial.submitted);
      host.host.updateGeometry(host.window.poll().geometry);
      host.retryFrame();
      expect(host.window.poll().submitted).toBe(initial.submitted + 1);
      await Bun.sleep(30);

      const acquire = host.window.acquireFrame.bind(host.window);
      let released = 0;
      host.window.acquireFrame = (geometry) => {
        const frame = acquire(geometry);
        return {
          ...frame,
          present() {
            host.window.resize(950, 680);
            return frame.present();
          },
          release() {
            frame.release();
            released++;
          },
        };
      };
      const before = host.window.poll().submitted;
      expect(() => {
        host.host.drawNow();
      }).not.toThrow();
      expect(released).toBe(1);
      expect(host.window.poll().submitted).toBe(before);
      host.window.acquireFrame = acquire;
      host.host.updateGeometry(host.window.poll().geometry);
      host.retryFrame();
      expect(host.window.poll().submitted).toBe(before + 1);
      await Bun.sleep(30);
      // A real failure must still escape, rather than being mistaken for resize.
      host.window.acquireFrame = () => {
        throw new Error("injected GPU failure");
      };
      expect(() => {
        host.host.drawNow();
      }).toThrow("injected GPU failure");
    } finally {
      await host.dispose();
    }
  },
  30_000,
);

test.skipIf(!process.env.YORE_SKIA_FFI_LIBRARY)(
  "a native session preserves the test realm's prebound typed worker hosts",
  async () => {
    const { startNativeDesktop } = await import("./desktop.ts");
    const { hasDesktopWorkerFactories } = await import("../../shell/desktop-worker-factories.ts");
    const { wrenWorkers } = await import("../../sdk/wren/worker-factory.ts");
    const profile = await mkdtemp(join(tmpdir(), "yore-prebound-workers-"));
    const storage = createNativeStorage(profile);
    storage.local.set("yore.welcome.disabled", "1");
    storage.local.set("yore.saver.disabled", "1");
    storage.dispose();
    expect(hasDesktopWorkerFactories()).toBe(true);
    try {
      const desktop = await startNativeDesktop({
        library: strictFixture(
          process.env.YORE_SKIA_FFI_LIBRARY,
          "expected process.env.YORE_SKIA_FFI_LIBRARY",
        ),
        profile,
        bootUser: "Worker Test",
        headless: {},
        width: 800,
        height: 600,
      });
      try {
        await desktop.ready;
        await desktop.owner.runtime.openApp("calc");
        const { appWindows } = await import("../../sdk/system/apps.ts");
        for (let i = 0; i < 100 && appWindows("calc").length === 0; i++) await Bun.sleep(50);
        expect(appWindows("calc").length).toBe(1);
      } finally {
        await desktop.dispose();
      }
      expect(hasDesktopWorkerFactories()).toBe(true);
      await wrenWorkers.create().dispose();
    } finally {
      await rm(profile, { recursive: true, force: true });
    }
  },
  30_000,
);

test("native SDL pinch record feeds Atlas WheelClassifier with exact scale factor", async () => {
  const { decodeNativeSdlWheelRecord } =
    await import("../../sdk/platform/native/native-input-decoder.ts");
  const { WheelClassifier } = await import("../../apps/atlas/map-gestures.ts");
  const classifier = new WheelClassifier();
  for (const [t, scale] of [
    [10, 1.25],
    [20, 0.8],
  ] as const) {
    const values = new Float64Array(16);
    values[0] = 5;
    values[2] = 30;
    values[3] = 40;
    values[11] = -100 * Math.log(scale);
    values[14] = 1;
    const sample = decodeNativeSdlWheelRecord((index) => values[index] ?? 0, 16);
    const action = classifier.classify(
      {
        deltaX: sample.deltaX,
        deltaY: sample.deltaY,
        unit: sample.unit ?? "pixel",
        ctrl: sample.modifiers?.ctrl ?? false,
        shift: sample.modifiers?.shift ?? false,
        pinch: sample.pinch,
      },
      t,
    );
    expect(action.kind).toBe("zoom");
    if (action.kind === "zoom") expect(action.factor).toBeCloseTo(scale, 12);
  }
});
