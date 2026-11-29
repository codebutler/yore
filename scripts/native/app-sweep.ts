import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
// A screenshot of every registered app on the native Skia desktop, one fresh
// desktop process per app (an app that hangs or takes the desktop down only
// loses its own shot). Compare two revisions with scripts/visual/png-diff.mjs:
//
//   bun scripts/native/app-sweep.ts <out dir>            # this checkout
//   bun scripts/native/app-sweep.ts <out dir> --app calc # one app, in-process
//   bun scripts/visual/png-diff.mjs <before> <after> <diff dir>
//
// Needs YORE_SKIA_FFI_LIBRARY, a display (run unsandboxed), and nothing else
// running a native desktop. Each app's failure lands in <out>/<app>.error.txt.
import { mkdir, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args: readonly (string | undefined)[] = process.argv.slice(2);
const [out, flag, only] = args;
const library = process.env.YORE_SKIA_FFI_LIBRARY;
if (!out || !library)
  throw new Error("Usage: YORE_SKIA_FFI_LIBRARY=… bun app-sweep.ts <out> [--app id]");
await mkdir(out, { recursive: true });
const outputDirectory = out;

async function shoot(id: string | null): Promise<void> {
  const { startNativeDesktop, createNativeStorage } = await import("./desktop.ts");
  const profile = await mkdtemp(join(tmpdir(), "yore-sweep-"));
  const storage = createNativeStorage(profile);
  storage.local.set("yore.saver.disabled", "1");
  storage.local.set("yore.welcome.disabled", "1");
  storage.dispose();
  const desktop = await startNativeDesktop({
    library: requiredFixtureValue(library, "Expected fixture value: library"),
    profile,
    bootUser: "Sweep",
  });
  await desktop.ready;
  const apps = await import("../../sdk/system/apps.ts");
  if (id === null) {
    const ids = [...apps.appsByKind("app"), ...apps.appsByKind("game")].map((app) => app.id);
    console.log(JSON.stringify(ids.sort()));
  } else {
    try {
      const module = await Promise.race([
        apps.loadAppModule(id),
        Bun.sleep(8000).then(() => Promise.reject(new Error("load timeout"))),
      ]);
      await Promise.race([module.show?.(), Bun.sleep(5000)]);
      await Bun.sleep(1500); // the window's opening effect
      await Bun.write(join(outputDirectory, `${id}.png`), desktop.renderer.screenshot());
    } catch (error) {
      await Bun.write(join(outputDirectory, `${id}.error.txt`), String(error));
    }
  }
  await Promise.race([desktop.dispose().then(() => desktop.closed), Bun.sleep(5000)]);
}

if (flag === "--app") {
  await shoot(only ?? null);
  process.exit(0);
}
const list = Bun.spawnSync(["bun", import.meta.path, out, "--app"], { stderr: "ignore" });
const ids = JSON.parse(
  list.stdout
    .toString()
    .split("\n")
    .findLast((line) => line.startsWith("[")) ?? "[]",
) as string[];
for (const id of ids) {
  const child = Bun.spawn(["bun", import.meta.path, out, "--app", id], {
    stdout: "ignore",
    stderr: "ignore",
  });
  // A hung app (spinning, deaf to SIGTERM) is killed outright.
  const timer = setTimeout(() => {
    child.kill("SIGKILL");
  }, 60_000);
  const code = await child.exited;
  clearTimeout(timer);
  if (code !== 0)
    await Bun.write(join(outputDirectory, `${id}.error.txt`), `process exit ${String(code)}`);
  console.log(`${id}: ${code === 0 ? "ok" : `exit ${String(code)}`}`);
}
