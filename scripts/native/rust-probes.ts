import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const crateDirectory = resolve(
  fileURLToPath(new URL("../../sdk/platform/native/yore-native", import.meta.url)),
);
const manifestPath = join(crateDirectory, "Cargo.toml");

function targetDirectory(): string {
  return process.env.YORE_NATIVE_PROBES_TARGET_DIR || join(tmpdir(), "yore-native-probes-cache");
}

function collectRustFiles(directory: string): string[] {
  if (!existsSync(directory)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...collectRustFiles(full));
    else if (entry.name.endsWith(".rs")) files.push(full);
  }
  return files.sort();
}

function probesFingerprint(): string {
  const hash = createHash("sha256");
  const inputs = [
    join(crateDirectory, "Cargo.toml"),
    join(crateDirectory, "Cargo.lock"),
    join(crateDirectory, "src/lib.rs"),
    join(crateDirectory, "src/skia/sdl.rs"),
    ...collectRustFiles(join(crateDirectory, "src/probes")),
    ...collectRustFiles(join(crateDirectory, "src/bin")),
  ];
  for (const file of inputs) {
    hash.update(file);
    hash.update("\0");
    hash.update(readFileSync(file));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function readStamp(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return null;
  }
}

function writeStamp(path: string, value: string): void {
  const temp = `${path}.${String(process.pid)}.${String(Date.now())}`;
  writeFileSync(temp, `${value}\n`);
  renameSync(temp, path);
}

function runCargo(args: string[], targetDir: string): void {
  mkdirSync(targetDir, { recursive: true });
  const result = Bun.spawnSync(["cargo", ...args], {
    env: {
      ...process.env,
      CARGO_TARGET_DIR: targetDir,
      MACOSX_DEPLOYMENT_TARGET: "14.0",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    const stderr = new TextDecoder().decode(result.stderr);
    const stdout = new TextDecoder().decode(result.stdout);
    throw new Error(
      `cargo ${args.join(" ")} failed (${String(result.exitCode)}):\n${stdout}${stderr}`,
    );
  }
}

let cachedDylib: { fingerprint: string; path: string } | undefined;

/** Build (or reuse cached) Rust native test-probe shared library (`libyore_native.dylib`). */
export function ensureNativeProbesDylib(): string {
  const fingerprint = probesFingerprint();
  if (cachedDylib?.fingerprint === fingerprint && existsSync(cachedDylib.path))
    return cachedDylib.path;
  const targetDir = targetDirectory();
  const dylib = join(targetDir, "release", "libyore_native.dylib");
  const stamp = join(targetDir, "release", ".yore-probes-dylib.sha256");
  if (!existsSync(dylib) || readStamp(stamp) !== fingerprint) {
    runCargo(
      [
        "rustc",
        "--release",
        "--locked",
        "--manifest-path",
        manifestPath,
        "--no-default-features",
        "--features",
        "probes",
        "--lib",
        "--crate-type",
        "cdylib",
      ],
      targetDir,
    );
    writeStamp(stamp, fingerprint);
  }
  cachedDylib = { fingerprint, path: dylib };
  return dylib;
}

export type NativeProbeBin = "yore-file-drag-receiver" | "yore-file-promise-source";

const cachedBins = new Map<NativeProbeBin, { fingerprint: string; path: string }>();

/** Build (or reuse cached) Rust native test-probe executable binary. */
export function ensureNativeProbeBin(name: NativeProbeBin): string {
  const fingerprint = probesFingerprint();
  const hit = cachedBins.get(name);
  if (hit?.fingerprint === fingerprint && existsSync(hit.path)) return hit.path;
  const targetDir = targetDirectory();
  const binPath = join(targetDir, "release", name);
  const stamp = join(targetDir, "release", `.${name}.sha256`);
  if (!existsSync(binPath) || readStamp(stamp) !== fingerprint) {
    runCargo(
      [
        "build",
        "--release",
        "--locked",
        "--manifest-path",
        manifestPath,
        "--no-default-features",
        "--features",
        "probes",
        "--bin",
        name,
      ],
      targetDir,
    );
    writeStamp(stamp, fingerprint);
  }
  cachedBins.set(name, { fingerprint, path: binPath });
  return binPath;
}
