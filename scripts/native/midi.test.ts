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
    "yore-muted": "1",
    "yore.welcome.disabled": "1",
    "yore.saver.disabled": "1",
  }))
    storage.local.set(key, value);
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: required(library, "scripts/native/midi.test.ts:16"),
    profile,
    bootUser: "MIDI Test",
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
          required(sdl, "scripts/native/midi.test.ts:54").symbols.SDL_PushEvent(ptr(bytes)),
        ).toBe(true);
      }
      await Bun.sleep(100);
    }
    const { loadAppModule, killApp } = await import("../../sdk/system/apps.ts");
    const app = await loadAppModule("amp");
    if (!app.openFile) throw new Error("Amp has no openFile handler");
    await app.openFile({
      file: "music/hanging-by-a-moment.mid",
      title: "LIFEHOUSE · HANGING BY A MOMENT",
    });
    await until(() => desktop.audio.queuedBytes > 0, "Seeded MIDI must reach SDL");
    expect(desktop.audio.gains.every((gain) => gain === 0)).toBe(true);
    await click("Pause");
    expect(desktop.audio.resources).toBe(0);
    await click("Toggle Sequencer");
    await click("Play");
    await until(() => desktop.audio.queuedBytes > 0, "Resume must produce audio");
    await click("Track position", 0.5);
    await until(() => desktop.audio.queuedBytes > 0, "Seek must resume audio");
    await click("Stop");
    expect(desktop.audio.resources).toBe(0);
    await click("Play");
    await until(() => desktop.audio.queuedBytes > 0, "Play after stop");
    // Toggle the existing shared Hybrid routing UI, not a native-only mode.
    await click("Cat Mode");
    await until(() => desktop.audio.queuedBytes > 0, "Hybrid must resume");
    if (Bun.env.YORE_NATIVE_MIDI_SCREENSHOT)
      await Bun.write(Bun.env.YORE_NATIVE_MIDI_SCREENSHOT, desktop.renderer.screenshot());
    {
      killApp("amp");
      await Promise.resolve();
    }
    expect(desktop.audio.resources).toBe(0);
    const reopened = await loadAppModule("amp");
    if (!reopened.openFile) throw new Error("Reopened Amp has no openFile handler");
    await reopened.openFile({ file: "music/numb.mid", title: "LINKIN PARK · NUMB" });
    await until(() => desktop.audio.queuedBytes > 0, "Reopened Amp must own fresh worker");
    {
      killApp("amp");
      await Promise.resolve();
    }
    expect(desktop.audio.resources).toBe(0);
  } finally {
    sdl?.close();
    await desktop.dispose();
  }
  expect(desktop.renderer.native.resources).toBe(0);
  expect(desktop.audio.resources).toBe(0);
  console.log("MIDI_DESKTOP_OK");
} else {
  test.skipIf(!library || Bun.env.YORE_SKIA_GPU_TESTS !== "1")(
    "native Amp seeded MIDI, transport, Hybrid, reopen and awaited shutdown",
    async () => {
      const temp = Bun.spawn(["mktemp", "-d", "/private/tmp/pc-midi-test.XXXXXX"]);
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
        expect(stdout).toContain("MIDI_DESKTOP_OK");
        expect(exit).toBe(0);
      } finally {
        await Bun.spawn(["rm", "-rf", profile]).exited;
      }
    },
    60000,
  );
}
