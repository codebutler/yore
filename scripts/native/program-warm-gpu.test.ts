// Stored Skia programs warm up from the moment the Metal context exists, on
// every loop: the app below never runs the native idle wait (it is how a
// standalone app's polling loop looks to the native side), and the stored
// programs are still compiled before it draws (#2927, #2928). The linked seed
// does the same for a fresh install, and a bad one does no harm. Needs
// YORE_SKIA_FFI_LIBRARY and YORE_SKIA_GPU_TESTS=1.
import { expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createNativeSkia } from "../../sdk/platform/native/skia/ffi.ts";
import { fileURLToPath } from "node:url";
import { editPrograms, PROGRAM_SEED, readProgramFile } from "./program-seed.ts";
import { required } from "../../sdk/std/testing/required.ts";

const library = process.env.YORE_SKIA_FFI_LIBRARY;
const gpuTest = library && process.env.YORE_SKIA_GPU_TESTS === "1" ? test : test.skip;

if (import.meta.main && process.argv[2] === "child") {
  // `store`: draw, so the programs it needs are written to the file.
  // `quit`: make the app and dispose it at once, mid warm-up.
  // `wait`: make the app and only wait; never draw, never idle-wait.
  const phase = process.argv[3];
  const owner = createNativeSkia(required(library, "program-warm-gpu: library"));
  const app = owner.createApp(5);
  const window = app.createWindow({ width: 120, height: 80, hidden: true });
  if (phase === "store") {
    const { kit } = owner;
    const frame = window.acquireFrame(window.poll().geometry);
    const canvas = frame.surface.getCanvas();
    const paint = new kit.Paint();
    canvas.clear(kit.Color(240, 240, 240));
    paint.setAntiAlias(true);
    paint.setColor(kit.Color(40, 80, 120));
    canvas.drawCircle(30, 30, 20, paint);
    canvas.drawRRect(kit.RRectXY(kit.XYWHRect(60, 10, 50, 30), 6, 6), paint);
    paint.setAntiAlias(false);
    canvas.drawRect(kit.XYWHRect(10, 55, 100, 15), paint);
    paint.delete();
    frame.present();
    frame.release();
  } else if (phase === "wait") {
    Bun.sleepSync(Number(process.argv[4] ?? "5000"));
  }
  // `quit`: dispose at once, while the warm-up threads still compile.
  app.dispose();
  owner.dispose();
  console.log("PROGRAM_WARM_CHILD_DONE");
  process.exit(0);
}

async function child(args: string[], file: string, seed = "0") {
  const proc = Bun.spawn([process.execPath, import.meta.path, "child", ...args], {
    env: {
      ...process.env,
      YORE_SKIA_PROGRAM_CACHE: file,
      YORE_SKIA_PROGRAM_SEED: seed,
      YORE_SKIA_PROGRAM_CACHE_DEBUG: "1",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  expect({ code, stdout: stdout.includes("PROGRAM_WARM_CHILD_DONE"), stderr }).toMatchObject({
    code: 0,
    stdout: true,
  });
  return stderr;
}

gpuTest(
  "stored programs warm up at launch, with no idle wait and no frame",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "yore-program-warm-"));
    try {
      const file = join(dir, "skia-programs.bin");
      const stored = await child(["store"], file);
      const count = stored.match(/\[skia-programs\] stored #/g)?.length ?? 0;
      expect(count).toBeGreaterThan(0);
      // Ten seconds for the warm-up under load; the child ends after it.
      const warmed = await child(["wait", "10000"], file);
      expect(warmed).toContain(`[skia-programs] loaded ${String(count)} from`);
      expect(warmed).toMatch(
        new RegExp(`warming ${String(count)} programs \\(0 from the seed\\) on \\d+ threads`),
      );
      const done = [...warmed.matchAll(/warm thread \d+: (\d+) programs/g)].map((m) =>
        Number(m[1]),
      );
      expect(done.reduce((sum, n) => sum + n, 0)).toBe(count);
      expect(warmed).toContain("(the last)");
      // An app that quits while the warm-up runs still ends cleanly.
      for (let run = 0; run < 3; run++) {
        const quit = await child(["quit"], file);
        expect(quit).toMatch(new RegExp(`warming ${String(count)} programs`));
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  60_000,
);

const seedFile = fileURLToPath(new URL("../../" + PROGRAM_SEED, import.meta.url));

gpuTest(
  "a fresh install warms the linked seed, and a bad seed is harmless",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "yore-program-seed-"));
    try {
      const seed = await readFile(seedFile);
      const count = readProgramFile(seed).programs.length;
      const fresh = await child(["wait", "10000"], join(dir, "none.bin"), "1");
      expect(fresh).toContain(
        `warming ${String(count)} programs (${String(count)} from the seed) on`,
      );
      expect(fresh).toContain("(the last)");
      // Warmed only: what the app stores is what it drew.
      expect(await stat(join(dir, "none.bin")).catch(() => null)).toBeNull();

      // A bare runtime, which is no app, warms none unless it is asked to.
      expect(await child(["quit"], join(dir, "bare.bin"), "")).toContain("warming 0 programs");

      // Another Skia's seed is refused whole, and left where it is.
      const other = Buffer.from(seed);
      other.writeUInt32LE((other.readUInt32LE(12) ^ 1) >>> 0, 12);
      const otherFile = join(dir, "other.bin");
      await writeFile(otherFile, other);
      const refused = await child(["store"], join(dir, "refused.bin"), otherFile);
      expect(refused).toContain("another build's seed: ignored");
      expect(refused).toContain("warming 0 programs");
      expect((await readFile(otherFile)).equals(other)).toBe(true);

      // Shaders this GPU cannot compile, pipelines it cannot build, and a
      // file cut short: the app still draws and ends cleanly.
      const broken = editPrograms(seed, (data) =>
        Buffer.from(data.toString("latin1").replaceAll("vertexMain", "vertex-ain"), "latin1"),
      );
      const brokenFile = join(dir, "broken.bin");
      await writeFile(brokenFile, broken);
      const missing = await child(["wait", "8000"], join(dir, "a.bin"), brokenFile);
      expect(missing).toContain("(the last)");
      expect(missing.match(/does not compile here: skipped/g)?.length).toBe(count);
      const cut = join(dir, "cut.bin");
      await writeFile(cut, seed.subarray(0, Math.floor(seed.length / 2)));
      expect(await child(["store"], join(dir, "b.bin"), cut)).toMatch(/stored #/);
      // Damaged pipeline descriptions behind right lengths: read no further.
      const damaged = Buffer.from(seed);
      damaged.fill(0xff, damaged.length - 200);
      const damagedFile = join(dir, "damaged.bin");
      await writeFile(damagedFile, damaged);
      const upTo = await child(["wait", "3000"], join(dir, "c.bin"), damagedFile);
      expect(upTo).toContain(`warming ${String(count - 1)} programs`);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
  90_000,
);
