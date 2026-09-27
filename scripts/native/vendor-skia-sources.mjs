// Refresh only from pinned, verified sources. Runtime never invokes this file.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

export const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function inside(root, path) {
  const result = resolve(root, path);
  const rel = relative(resolve(root), result);
  if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith("../")) {
    throw new Error(`Path escapes source directory: ${path}`);
  }
  return result;
}

export function verifyBytes(bytes, expected, label) {
  if (sha256(bytes) !== expected) throw new Error(`SHA256 mismatch: ${label}`);
  return bytes;
}

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited ${result.status}`);
  return result.stdout?.toString().trim();
}

function put(path, bytes) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

export function verifySources(root, manifest) {
  const patched = new Map();
  for (const patch of manifest.patches ?? []) {
    verifyBytes(readFileSync(inside(root, patch.path)), patch.sha256, patch.path);
    for (const [path, hash] of Object.entries(patch.outputs))
      patched.set(`${patch.directory}/${path}`, hash);
  }
  const files = [...manifest.files, ...(manifest.npm ?? []).flatMap((pkg) => pkg.files)];
  for (const file of files) {
    verifyBytes(
      readFileSync(inside(root, file.path)),
      patched.get(file.path) ?? file.sha256,
      file.path,
    );
  }
  return files.length;
}

async function obtain(file, cache, fetchAllowed) {
  const cached = inside(cache, file.sha256);
  if (!existsSync(cached)) {
    if (!fetchAllowed)
      throw new Error(`Offline source cache miss: ${file.path}; use --fetch explicitly`);
    const response = await fetch(file.url);
    if (!response.ok) throw new Error(`Download failed ${response.status}: ${file.url}`);
    put(cached, verifyBytes(Buffer.from(await response.arrayBuffer()), file.sha256, file.path));
  }
  const bytes = verifyBytes(readFileSync(cached), file.sha256, file.path);
  if (file.gitBlob) {
    const blob = createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    if (blob !== file.gitBlob) throw new Error(`Git blob mismatch: ${file.path}`);
  }
  return bytes;
}

async function obtainNpm(pkg, cache, fetchAllowed) {
  if (pkg.files.every((file) => existsSync(inside(cache, file.sha256)))) return;
  if (!fetchAllowed) throw new Error(`Offline source cache miss: ${pkg.package}@${pkg.version}`);
  const response = await fetch(pkg.url);
  if (!response.ok) throw new Error(`Download failed ${response.status}: ${pkg.url}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (`sha512-${createHash("sha512").update(bytes).digest("base64")}` !== pkg.integrity) {
    throw new Error(`Archive integrity mismatch: ${pkg.package}`);
  }
  const temp = mkdtempSync(join(tmpdir(), "yore-skia-archive-"));
  try {
    const archive = join(temp, "source.tgz");
    writeFileSync(archive, bytes);
    for (const file of pkg.files) {
      inside(temp, file.member);
      const data = spawnSync("tar", ["-xOf", archive, file.member], { maxBuffer: 8 * 1024 * 1024 });
      if (data.status !== 0) throw new Error(`Archive member missing: ${file.member}`);
      put(inside(cache, file.sha256), verifyBytes(data.stdout, file.sha256, file.path));
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export async function refreshSources(root, manifest, cache, fetchAllowed = false) {
  const temp = mkdtempSync(join(tmpdir(), "yore-skia-source-"));
  try {
    for (const pkg of manifest.npm ?? []) await obtainNpm(pkg, cache, fetchAllowed);
    const files = [...manifest.files, ...(manifest.npm ?? []).flatMap((pkg) => pkg.files)];
    for (const file of files) put(inside(temp, file.path), await obtain(file, cache, fetchAllowed));
    for (const patch of manifest.patches ?? []) {
      const path = inside(root, patch.path);
      verifyBytes(readFileSync(path), patch.sha256, patch.path);
      run("git", ["apply", "--check", path], { cwd: inside(temp, patch.directory) });
      run("git", ["apply", path], { cwd: inside(temp, patch.directory) });
      put(inside(temp, patch.path), readFileSync(path));
    }
    verifySources(temp, manifest);
    // These directories contain generated source selections only. A refresh
    // removes files dropped from the manifest instead of leaving stale code.
    for (const directory of ["upstream", "support", "type-dependencies", "licenses"]) {
      if (files.some((file) => file.path.startsWith(`${directory}/`))) {
        rmSync(inside(root, directory), { recursive: true, force: true });
      }
    }
    for (const file of files) put(inside(root, file.path), readFileSync(inside(temp, file.path)));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

async function main() {
  const args = process.argv.slice(2);
  const refresh = args.includes("--refresh");
  const cacheIndex = args.indexOf("--cache");
  if (refresh && cacheIndex === -1)
    throw new Error("Refresh requires --cache <external source cache>");
  for (const name of ["node-api-jsi", "react-native-skia"]) {
    const root = join(repository, "vendor", name);
    const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"));
    if (refresh)
      await refreshSources(
        root,
        manifest,
        resolve(args[cacheIndex + 1], "sources"),
        args.includes("--fetch"),
      );
    console.log(`${name}: verified ${verifySources(root, manifest)} source files`);
  }
  if (refresh) run(process.execPath, [join(repository, "vendor/react-native-skia/build.mjs")]);
}

if (import.meta.main) await main();
