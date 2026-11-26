import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
/** Opt-in native Skia journey: a DOSBox guest writes a file, shuts down, and
 * reads it in a new desktop process. Run with a built Skia FFI dylib:
 * bun scripts/native/dosbox-file-persistence-smoke.ts /path/to/libyore-skia.dylib
 */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { createNativeStorage, startNativeDesktop } from "./desktop.ts";

const FILE = "/Home/Library/dosbox/A.TXT";
const EXPECTED = [104, 105, 13, 10]; // DOS `echo hi` plus CRLF.

function pushKey(
  push: (bytes: Uint8Array) => void,
  kind: number,
  scancode: number,
  keycode: number,
  modifiers: number,
): void {
  // SDL_KeyboardEvent in the pinned SDL 3.4.16 native dependency.
  const bytes = new Uint8Array(128);
  const data = new DataView(bytes.buffer);
  data.setUint32(0, kind, true);
  data.setUint32(24, scancode, true);
  data.setUint32(28, keycode, true);
  data.setUint16(32, modifiers, true);
  data.setUint8(36, kind === 0x300 ? 1 : 0);
  push(bytes);
}

async function sendCommand(push: (bytes: Uint8Array) => void, text: string): Promise<void> {
  const scans: Record<string, number | undefined> = {
    a: 4,
    c: 6,
    e: 8,
    h: 11,
    i: 12,
    o: 18,
    p: 19,
    t: 23,
    x: 27,
    y: 28,
    " ": 44,
    ".": 55,
    ">": 55,
    "\n": 40,
  };
  for (const character of text) {
    if (character === ">") pushKey(push, 0x300, 225, 0x400000e1, 1);
    const scancode = scans[character];
    if (scancode === undefined) throw new Error(`Unsupported smoke-test key: ${character}`);
    const keycode = character === "\n" ? 13 : character.charCodeAt(0);
    for (const kind of [0x300, 0x301])
      pushKey(push, kind, scancode, keycode, character === ">" ? 1 : 0);
    if (character === ">") pushKey(push, 0x301, 225, 0x400000e1, 0);
    await Bun.sleep(45);
  }
}

async function runPhase(library: string, profile: string, phase: "create" | "verify") {
  await mkdir(profile, { recursive: true });
  const storage = createNativeStorage(profile);
  storage.local.set("yore.saver.disabled", "1");
  storage.local.set("yore.welcome.disabled", "1");
  storage.dispose();
  const desktop = await startNativeDesktop({ library, profile, bootUser: "DOSBox Smoke" });
  try {
    await desktop.ready;
    const { openApp } = await import("../../sdk/system/apps.ts");
    const { readBlob, stat } = await import("../../sdk/system/files.ts");
    const marker = join(profile, "expected-file-id");
    if (phase === "verify") {
      const before = await stat(FILE);
      if (!before || before.id !== (await readFile(marker, "utf8")))
        throw new Error("DOSBox file identity was not restored at native startup");
    }
    await openApp("dosbox");
    await Bun.sleep(8000);
    const manifest = JSON.parse(
      await readFile(join(dirname(library), "manifest.json"), "utf8"),
    ) as {
      sdl: { path: string };
    };
    const sdl = dlopen(manifest.sdl.path, {
      SDL_PushEvent: { args: [FFIType.ptr], returns: FFIType.bool },
    });
    try {
      const push = (bytes: Uint8Array) => {
        if (!sdl.symbols.SDL_PushEvent(ptr(bytes))) throw new Error("SDL_PushEvent failed");
      };
      const button = (down: boolean) => {
        const bytes = new Uint8Array(128);
        const data = new DataView(bytes.buffer);
        data.setUint32(0, down ? 0x401 : 0x402, true);
        data.setUint8(24, 1);
        data.setUint8(25, down ? 1 : 0);
        data.setFloat32(28, 250, true);
        data.setFloat32(32, 430, true);
        push(bytes);
      };
      button(true);
      await Bun.sleep(40);
      button(false);
      await Bun.sleep(200);
      await sendCommand(push, phase === "create" ? "echo hi > a.txt\n" : "type a.txt\n");
      await Bun.sleep(1500);
      await Bun.write(join(profile, `dosbox-${phase}.png`), desktop.renderer.screenshot());
      const entry = await stat(FILE);
      if (!entry) throw new Error("DOSBox guest file is missing from VFS");
      const bytes = [...new Uint8Array(await (await readBlob(FILE)).arrayBuffer())];
      if (
        bytes.length !== EXPECTED.length ||
        bytes.some((value, index) => value !== EXPECTED[index])
      )
        throw new Error(`Unexpected DOSBox guest file bytes: ${bytes.join(",")}`);
      if (phase === "create")
        await writeFile(marker, requiredFixtureValue(entry.id, "Guest file id missing"));
      console.log(`${phase}: ${FILE}, id=${String(entry.id)}, bytes=${bytes.join(",")}`);
    } finally {
      sdl.close();
    }
  } finally {
    await Promise.race([
      desktop.dispose(),
      Bun.sleep(5000).then(() => {
        throw new Error("Native desktop teardown timed out");
      }),
    ]);
  }
  // The app has background network timers unrelated to this isolated journey.
  process.exit(0);
}

const library = process.argv[2];
const profile = process.argv[3];
const phase = process.argv[4];
if (!library) throw new Error("Provide the built native Skia FFI dylib path");
if (profile && (phase === "create" || phase === "verify")) {
  await runPhase(resolve(library), resolve(profile), phase);
} else {
  const isolatedProfile = await mkdtemp(join(tmpdir(), "yore-dosbox-file-smoke-"));
  for (const next of ["create", "verify"]) {
    const child = Bun.spawn([process.execPath, import.meta.path, library, isolatedProfile, next], {
      stdout: "inherit",
      stderr: "inherit",
    });
    if ((await child.exited) !== 0) throw new Error(`DOSBox ${next} phase failed`);
  }
  console.log(`Screenshots and isolated profile: ${isolatedProfile}`);
}
