import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { createNativeRenderer } from "./desktop.ts";
import { themePalette } from "../../sdk/platform/theme-palette.ts";
import { Window } from "../../sdk/gui/internal/widgets/window.ts";
import { Box } from "../../sdk/gui/internal/widgets/box.ts";
import { windowEffects } from "../../sdk/platform/renderer/window-effects.ts";
const gpuTest =
  process.env.YORE_SKIA_FFI_LIBRARY && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

gpuTest(
  "native desktop effect frames own captures, settle actions and stop repainting",
  async () => {
    const host = await createNativeRenderer({
      library: required(
        process.env.YORE_SKIA_FFI_LIBRARY,
        "scripts/native/window-effects.test.ts:15",
      ),
      repository: fileURLToPath(new URL("../../", import.meta.url)),
      preferences: {
        read: () => ({
          palette: themePalette("light"),
          colorScheme: "light",
          reducedMotion: false,
        }),
        subscribe: () => () => {},
      },
      links: { open: () => {} },
    });
    const advance = async (count: number) => {
      for (let i = 0; i < count; i += 4) {
        host.scheduler.advance(64);
        await Bun.sleep(16);
        host.window.poll();
      }
    };
    try {
      const win = new Window({ frame: { name: "Effects", width: 280, height: 180 } }).child(
        new Box().w(140).h(80),
      );
      const mounted = host.host.environment.mount(win);
      win.reveal(false);
      win.setGeometry({ left: 100, top: 80 });
      host.scheduler.advance(16);
      const effects = windowEffects();
      const reveal = effects.reveal([win.frameId()]);
      await advance(34);
      expect(await reveal).toBe(true);
      let minimized = 0;
      const target = { left: 30, top: 660, width: 100, height: 30 };
      const minimize = effects.genieMinimize(win.frameId(), target, [win.frameId()], () => {
        minimized++;
        win.applyFrameState({ minimized: true });
      });
      await advance(33);
      expect(await minimize).toBe(true);
      expect(minimized).toBe(1);
      const restore = effects.genieRestore(win.frameId(), target, [win.frameId()], () => {
        win.applyFrameState({ minimized: false });
      });
      await advance(33);
      expect(await restore).toBe(true);
      const morph = effects.morphResize(win.frameId(), () =>
        win.setGeometry({ width: 380, height: 240 }),
      );
      await advance(17);
      await morph;
      expect(win.frame().width).toBe(380);
      const wobble = effects.wobble([win.frameId()], { x: 120, y: 90 });
      expect(wobble).not.toBeNull();
      win.setGeometry({ left: 150, top: 110 });
      host.scheduler.advance(16);
      required(wobble, "scripts/native/window-effects.test.ts:70").release();
      await advance(120);
      const before = host.window.poll().submitted;
      host.scheduler.advance(16);
      expect(host.window.poll().submitted).toBe(before);
      effects.dissolve("dust", [win.frameId()]);
      host.scheduler.advance(16);
      mounted.dispose();
      await advance(84);
    } finally {
      await host.dispose();
    }
    expect(host.native.resources).toBe(0);
  },
);

import { desktopEffects } from "../../sdk/platform/renderer/desktop-effects.ts";
gpuTest("native cube captures each semantic workspace and retires every GPU face", async () => {
  const host = await createNativeRenderer({
    library: required(
      process.env.YORE_SKIA_FFI_LIBRARY,
      "scripts/native/window-effects.test.ts:89",
    ),
    repository: fileURLToPath(new URL("../../", import.meta.url)),
    preferences: {
      read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion: false }),
      subscribe: () => () => {},
    },
    links: { open: () => {} },
  });
  try {
    const win = new Window({ frame: { name: "Cube", width: 280, height: 180 } });
    const mounted = host.host.environment.mount(win);
    win.reveal(false);
    let switches = 0;
    const cube = desktopEffects().cube(2, () => {
      switches++;
      win.setGeometry({ left: 100 + 100 * switches, top: 100 });
    });
    for (let i = 0; i < 31; i++) {
      host.scheduler.advance(64);
      await Bun.sleep(16);
      host.window.poll();
    }
    expect(await cube).toBe(true);
    expect(switches).toBe(2);
    const pending = desktopEffects().cube(-1, () => {
      switches++;
    });
    host.scheduler.advance(16);
    mounted.dispose();
    await host.dispose();
    expect(await pending).toBe(false);
  } finally {
    await host.dispose();
  }
  expect(host.native.resources).toBe(0);
});

gpuTest("native effect replacement and reentrant sheet removal retire exact captures", async () => {
  const host = await createNativeRenderer({
    library: required(
      process.env.YORE_SKIA_FFI_LIBRARY,
      "scripts/native/window-effects.test.ts:128",
    ),
    repository: fileURLToPath(new URL("../../", import.meta.url)),
    preferences: {
      read: () => ({ palette: themePalette("light"), colorScheme: "light", reducedMotion: false }),
      subscribe: () => () => {},
    },
    links: { open: () => {} },
  });
  try {
    const win = new Window({ frame: { name: "Replacement", width: 280, height: 180 } });
    const mounted = host.host.environment.mount(win);
    win.reveal(false);
    const effects = windowEffects();
    // Startup does not await an animation before a native input/render pump exists.
    expect(effects.hostsEnabled()).toBe(false);
    host.scheduler.advance(16);
    expect(effects.hostsEnabled()).toBe(true);
    let obsoleteDone = 0;
    const obsolete = effects.genieMinimize(
      win.frameId(),
      { left: 20, top: 650, width: 80, height: 30 },
      [win.frameId()],
      () => obsoleteDone++,
    );
    host.scheduler.advance(16);
    const replacement = effects.reveal([win.frameId()], "interlace");
    expect(await obsolete).toBe(false);
    for (let i = 0; i < 9; i++) {
      await Bun.sleep(16);
      host.window.poll();
      host.scheduler.advance(64);
    }
    expect(await replacement).toBe(true);
    expect(obsoleteDone).toBe(0);
    const sheet = effects.sheet(
      win.frameId(),
      () => ({ left: 50, top: 80, width: 200, height: 1 }),
      "restore",
      () => {
        mounted.dispose();
      },
    );
    await Bun.sleep(16);
    host.window.poll();
    host.scheduler.advance(16);
    expect(await sheet).toBe(false);
    await host.dispose();
  } finally {
    await host.dispose();
  }
  expect(host.native.resources).toBe(0);
});
