// Build a static-FFI control probe without changing the desktop's runtime.
// Usage: SCRIPTC=/path/to/scriptc bun scripts/native/scriptc/build-probe.mjs /tmp/output
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

if (process.platform !== "darwin") throw new Error("This probe currently targets macOS");
if (!process.argv[2]) throw new Error("Pass an output directory outside the checkout");
const output = resolve(process.argv[2]);
const source = fileURLToPath(new URL("./", import.meta.url));
const compiler = process.env.SCRIPTC || "scriptc";
/** @param {string} command @param {string[]} args */
function run(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} failed (${String(result.status)}):\n${result.stdout}${result.stderr}`,
    );
  }
  return result.stdout.trim();
}
const version = run(compiler, ["--version"]);
await mkdir(output, { recursive: true });
run("clang", ["-c", join(source, "bridge.c"), "-o", join(output, "bridge.o")]);
run("ar", ["rcs", join(output, "libbridge.a"), join(output, "bridge.o")]);
const manifest = join(output, "ffi.json");
await writeFile(
  manifest,
  JSON.stringify({
    ffi_format: 1,
    functions: [
      {
        name: "checkDrag",
        symbol: "yore_scriptc_check_drag",
        params: ["f64", "f64", "f64"],
        returns: "f64",
      },
    ],
    libraries: ["./libbridge.a"],
    system_libraries: [],
  }),
);
const executable = join(output, "drag");
run(compiler, ["build", join(source, "drag.ts"), "--ffi", manifest, "-o", executable]);
const actual = run(executable, []);
const expected = '{"snapped":24,"offset":-0.25,"eased":23.75}';
if (actual !== expected) throw new Error(`Unexpected probe output: ${actual}`);
console.log(`scriptc ${version}: static FFI probe passed\n${executable}`);
console.log(run("otool", ["-L", executable]));
