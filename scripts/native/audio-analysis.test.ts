import { parseSdlBuildManifest } from "./sdl-build-manifest.ts";
import { required } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { dlopen, ptr } from "bun:ffi";
import { createNativeStorage, startNativeDesktop } from "./desktop.ts";
const library = Bun.env.YORE_SKIA_FFI_LIBRARY;
if (import.meta.main && Bun.argv[2] === "child") {
  const profile = Bun.argv[3];
  const storage = createNativeStorage(profile);
  for (const [key, value] of Object.entries({
    "yore-muted": "0",
    "yore-volume": "0.3",
    "yore.welcome.disabled": "1",
    "yore.saver.disabled": "1",
  }))
    storage.local.set(key, value);
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/audio-analysis.test.ts:17"),
    profile,
    bootUser: "Analysis Test",
    width: 1280,
    height: 720,
  });
  async function until(check: () => boolean, label: string) {
    const end = performance.now() + 5000;
    while (!check() && performance.now() < end) await Bun.sleep(10);
    if (!check()) throw new Error(label);
  }
  const sdlSymbols = { SDL_PushEvent: { args: ["ptr"], returns: "bool" } } as const;
  let sdl: ReturnType<typeof dlopen<typeof sdlSymbols>> | null = null;
  try {
    await desktop.ready;
    const manifest = parseSdlBuildManifest(
      await Bun.file(new URL("./manifest.json", new URL("file://" + String(library)))).text(),
    );
    sdl = dlopen(manifest.sdl.path, sdlSymbols);
    async function click(label: string, fraction = 0.5) {
      let rect: { left: number; top: number; width: number; height: number } | undefined;
      for (const root of desktop.renderer.host.inputRoots.snapshot().roots) {
        const tree = desktop.renderer.host.renderer.tree(root.rootId);
        tree.scene.walk((node) => {
          if (node.state.semantics.label === label || node.state.content.tooltip === label) {
            const box = tree.rect(node.id);
            if (box.width > 0 && box.height > 0) rect = box;
          }
        });
      }
      if (!rect) throw new Error("Missing control: " + label);
      for (const down of [true, false]) {
        const bytes = new Uint8Array(128),
          view = new DataView(bytes.buffer);
        view.setUint32(0, down ? 0x401 : 0x402, true);
        view.setUint8(24, 1);
        view.setUint8(25, +down);
        view.setFloat32(28, rect.left + rect.width * fraction, true);
        view.setFloat32(32, rect.top + rect.height / 2, true);
        expect(
          required(sdl, "scripts/native/audio-analysis.test.ts:55").symbols.SDL_PushEvent(
            ptr(bytes),
          ),
        ).toBe(true);
      }
      await Bun.sleep(100);
    }
    const { loadAppModule, killApp } = await import("../../sdk/system/apps.ts");
    const { readFrequencyData, readWaveData } = await import("../../sdk/platform/audio.ts");
    const { trayIcons } = await import("../../sdk/system/tray/internal/model.ts");
    const app = await loadAppModule("amp");
    if (!app.openFile) throw new Error("Amp has no openFile handler");
    function scenes() {
      const result: unknown[] = [];
      for (const root of desktop.renderer.host.inputRoots.snapshot().roots) {
        const tree = desktop.renderer.host.renderer.tree(root.rootId);
        tree.scene.walk((node) => {
          const scene: unknown = Reflect.get(node.state.content, "canvasScene");
          if (node.state.semantics.label === "Audio visualization" && scene != null) {
            if (
              typeof scene !== "object" ||
              !("primitives" in scene) ||
              !Array.isArray(scene.primitives)
            )
              throw new TypeError(
                "Audio analysis probe requires the historical canvasScene.primitives contract",
              );
            if (scene.primitives.length) {
              expect(tree.rect(node.id).height).toBeGreaterThan(50);
              result.push(scene.primitives);
            }
          }
        });
      }
      return JSON.stringify(result);
    }
    async function verifyPlayback() {
      if (!app.hide || !app.show) throw new Error("Amp has no show/hide handlers");
      await until(
        () => !!readFrequencyData()?.some((v) => v > 0),
        "Spectrum must observe consumed PCM",
      );
      await until(
        () => !!readWaveData()?.some((v) => v !== 128),
        "Waveform must observe consumed PCM",
      );
      const before = scenes();
      await Bun.sleep(150);
      expect(scenes()).not.toBe(before);
      await click("Pause");
      const paused = scenes();
      await Bun.sleep(150);
      expect(scenes()).toBe(paused);
      expect(desktop.audio.resources).toBe(0);
      await click("Play");
      await until(() => !!readFrequencyData()?.some((v) => v > 0), "Resume analysis");
      await click("Track position", 0.25);
      await until(() => !!readFrequencyData()?.some((v) => v > 0), "Seek analysis");
      const { setMuted } = await import("../../sdk/system/audio.ts");
      setMuted(true);
      expect(readWaveData()?.every((v) => v === 128)).toBe(true);
      setMuted(false);
      await until(() => !!readWaveData()?.some((v) => v !== 128), "Unmute analysis");
      app.hide();
      await Promise.resolve();
      await until(
        () =>
          trayIcons
            .get()
            .some((icon) => icon.id === "amp" && icon.spec.get().equalizer?.some((v) => v > 0)),
        "Hidden Amp tray must animate",
      );
      await app.show();
      await Bun.sleep(1000);
      for (let mode = 0; mode < 3; mode++) {
        const current = scenes();
        expect(current).not.toBe("[]");
        if (Bun.env.YORE_NATIVE_ANALYSIS_SCREENSHOT)
          await Bun.write(
            Bun.env.YORE_NATIVE_ANALYSIS_SCREENSHOT.replace(".png", `-${String(mode)}.png`),
            desktop.renderer.screenshot(),
          );
        await click("Audio visualization");
        await Bun.sleep(200);
      }
      if (Bun.env.YORE_NATIVE_ANALYSIS_SCREENSHOT)
        await Bun.write(Bun.env.YORE_NATIVE_ANALYSIS_SCREENSHOT, desktop.renderer.screenshot());
      await click("Stop");
      expect(desktop.audio.resources).toBe(0);
      expect(readFrequencyData()?.every((v) => v === 0)).toBe(true);
    }
    await app.openFile({
      file: "music/hanging-by-a-moment.mid",
      title: "LIFEHOUSE · HANGING BY A MOMENT",
    });
    await verifyPlayback();
    const { write } = await import("../../sdk/system/files.ts");
    const entry = await write("/Home/Music/Analysis.mp3", {
      type: "music",
      kind: "audio",
      title: "Analysis",
      blob: new Blob(
        [
          await Bun.file(
            new URL("../../vendor/tuxracer/assets/music/winning.mp3", import.meta.url),
          ).arrayBuffer(),
        ],
        { type: "audio/mpeg" },
      ),
    });
    await app.openFile(entry);
    await verifyPlayback();
    killApp("amp");
    await Promise.resolve();
    expect(desktop.audio.resources).toBe(0);
  } finally {
    sdl?.close();
    await desktop.dispose();
  }
  expect(desktop.renderer.native.resources).toBe(0);
  expect(desktop.audio.resources).toBe(0);
  console.log("ANALYSIS_DESKTOP_OK");
} else {
  test.skipIf(!library || Bun.env.YORE_SKIA_GPU_TESTS !== "1")(
    "native Amp MIDI and recorded analysis, Viz, tray, pause and shutdown",
    async () => {
      const temp = Bun.spawn(["mktemp", "-d", "/private/tmp/pc-analysis-test.XXXXXX"]);
      const profile = (await new Response(temp.stdout).text()).trim();
      expect(await temp.exited).toBe(0);
      try {
        const child = Bun.spawn([Bun.argv[0], import.meta.filename, "child", profile], {
          env: Bun.env,
          stdout: "pipe",
          stderr: "pipe",
        });
        const [stdout, stderr, exit] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        if (exit !== 0) throw new Error(stdout + "\n" + stderr);
        expect(stdout).toContain("ANALYSIS_DESKTOP_OK");
        expect(exit).toBe(0);
      } finally {
        await Bun.spawn(["rm", "-rf", profile]).exited;
      }
    },
    60000,
  );
}
