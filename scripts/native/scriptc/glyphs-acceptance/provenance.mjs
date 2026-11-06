import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, resolve, isAbsolute } from "node:path";
import { repository, sha256 } from "./assets.mjs";

export function fileRecord(path) {
  const full = resolve(path);
  const bytes = readFileSync(full);
  return { path: full, bytes: bytes.length, sha256: sha256(bytes) };
}

function git(cwd, ...args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

export function sourceRecord(root = repository) {
  // Include untracked harness/host work: a git revision alone does not identify
  // the source compiled during implementation. Never include profile data.
  const paths = git(
    root,
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "-z",
    "apps/glyphs",
    "sdk",
    "scripts/native",
    "tsconfig.json",
    "package.json",
    "bun.lock",
    "vendor/skia/manifest.json",
  )
    .split("\0")
    .filter(Boolean)
    .sort();
  const files = paths.map((path) => ({ ...fileRecord(join(root, path)), path }));
  return {
    commit: git(root, "rev-parse", "HEAD"),
    status: git(root, "status", "--short"),
    sha256: sha256(JSON.stringify(files)),
    files,
  };
}

function verifyFiles(records, root, label) {
  if (!Array.isArray(records) || records.length === 0) throw new Error(`Empty ${label} inventory`);
  const paths = new Set();
  return records.map((record) => {
    if (!record.path || !/^[a-f0-9]{64}$/.test(record.sha256))
      throw new Error(`Invalid ${label} inventory record`);
    const path = resolve(root, record.path);
    if (paths.has(path)) throw new Error(`Duplicate ${label} input: ${path}`);
    paths.add(path);
    const actual = fileRecord(path);
    if (record.sha256 !== actual.sha256) throw new Error(`${label} hash mismatch: ${path}`);
    return actual;
  });
}

export function compilerRecord(compiler) {
  if (!compiler?.sourceRoot || !compiler.sourceCommit)
    throw new Error("Compiler source root/commit are required");
  const source = realpathSync(compiler.sourceRoot);
  for (const kind of ["launcher", "compiler", "llvm-helper", "runtime"])
    if (!compiler.artifacts?.some((file) => file.kind === kind))
      throw new Error(`Incomplete compiler inventory: missing ${kind}`);
  const files = verifyFiles(compiler.artifacts, source, "compiler");
  const sourceCommit = git(source, "rev-parse", "HEAD");
  if (sourceCommit !== compiler.sourceCommit) throw new Error("Compiler source commit mismatch");
  return {
    sourceRoot: source,
    sourceCommit,
    status: git(source, "status", "--short"),
    diffSha256: sha256(execFileSync("git", ["diff", "HEAD"], { cwd: source })),
    sha256: sha256(JSON.stringify(files)),
    files,
  };
}

export function verifyBuildManifest(manifest, { sourceRoot, assetRoot, binary, assets }) {
  if (manifest.schema !== 1) throw new Error("Unsupported build manifest schema");
  const source = realpathSync(sourceRoot);
  const assetDirectory = realpathSync(assetRoot);
  if (realpathSync(manifest.source.root) !== source) throw new Error("Source root mismatch");
  if (realpathSync(manifest.assets.root) !== assetDirectory) throw new Error("Asset root mismatch");
  if (realpathSync(manifest.binary.path) !== realpathSync(binary))
    throw new Error("Binary path mismatch");
  const executable = fileRecord(binary);
  if (executable.sha256 !== manifest.binary.sha256) throw new Error("Binary hash mismatch");
  const sources = verifyFiles(manifest.source.files, source, "source");
  if (manifest.source.commit !== git(source, "rev-parse", "HEAD"))
    throw new Error("Source commit mismatch");
  const assetFiles = verifyFiles(manifest.assets.files, assetDirectory, "asset");
  const identities = (files) =>
    files
      .map(({ path, sha256: hash }) => ({ path, sha256: hash }))
      .sort((a, b) => a.path.localeCompare(b.path, "en"));
  const expectedAssets = assets.files.map((file) => ({
    ...file,
    path: resolve(assetDirectory, file.path),
  }));
  if (JSON.stringify(identities(assetFiles)) !== JSON.stringify(identities(expectedAssets)))
    throw new Error("Asset inventory differs from required Glyphs corpus/fonts");
  const compiler = compilerRecord(manifest.compiler);
  const inputs = manifest.inputs;
  if (!inputs?.entry || !sources.some((file) => file.path === resolve(source, inputs.entry)))
    throw new Error("Build entry missing from source inventory");
  const configuration = verifyFiles(inputs.configuration, source, "configuration");
  // scriptc selects tsconfig.json by entry-directory ancestry, without a
  // project/config CLI flag. Record that actual route instead of inventing one.
  const entry = resolve(source, inputs.entry);
  const implicitConfiguration = configuration.filter(
    (_, index) => inputs.configuration[index].implicit === true,
  );
  let nearestConfiguration = null;
  if (implicitConfiguration.length) {
    for (let directory = dirname(entry); ; directory = dirname(directory)) {
      const candidate = join(directory, "tsconfig.json");
      if (existsSync(candidate)) {
        nearestConfiguration = candidate;
        break;
      }
      if (dirname(directory) === directory) break;
    }
    if (
      !nearestConfiguration ||
      !implicitConfiguration.some((file) => file.path === nearestConfiguration)
    )
      throw new Error("Implicit entry-selected tsconfig is missing from configuration inventory");
    const consumed = new Set();
    function configurationChain(path) {
      if (consumed.has(path)) return;
      consumed.add(path);
      if (!configuration.some((file) => file.path === path))
        throw new Error(`Consumed tsconfig missing from inventory: ${path}`);
      const config = JSON.parse(readFileSync(path, "utf8"));
      const bases =
        config.extends === undefined
          ? []
          : Array.isArray(config.extends)
            ? config.extends
            : [config.extends];
      for (const base of bases) {
        if (typeof base !== "string" || (!base.startsWith(".") && !isAbsolute(base)))
          throw new Error("Only the actual relative/absolute config extends route is supported");
        const inherited = resolve(dirname(path), base);
        configurationChain(inherited.endsWith(".json") ? inherited : inherited + ".json");
      }
    }
    configurationChain(nearestConfiguration);
    for (const file of implicitConfiguration)
      if (!consumed.has(file.path))
        throw new Error(`Implicit config was not consumed: ${file.path}`);
  }
  const ffi = verifyFiles(inputs.ffi, source, "FFI");
  const nativeArchives = verifyFiles(inputs.nativeArchives, source, "native archive");
  const archivedPaths = new Set(nativeArchives.map((file) => realpathSync(file.path)));
  for (const file of ffi) {
    const description = JSON.parse(readFileSync(file.path, "utf8"));
    for (const library of description.libraries ?? []) {
      if (!/\.(?:a|o)$/.test(library)) continue;
      const archive = realpathSync(resolve(dirname(file.path), library));
      if (!archivedPaths.has(archive))
        throw new Error(`FFI native archive missing from inventory: ${library}`);
    }
  }
  const command = manifest.command;
  if (
    !command?.executable ||
    !command.cwd ||
    !Array.isArray(command.argv) ||
    command.argv.some((value) => typeof value !== "string")
  )
    throw new Error("Build command is incomplete");
  const commandPaths = [command.executable, ...command.argv].map((path) =>
    resolve(command.cwd, path),
  );
  const launchers = manifest.compiler.artifacts
    .filter((file) => file.kind === "launcher")
    .map((file) => resolve(compiler.sourceRoot, file.path));
  if (!launchers.some((path) => commandPaths.includes(path)))
    throw new Error("Build command does not name a recorded compiler artifact");
  for (const file of [
    fileRecord(entry),
    ...configuration.filter((file) => !implicitConfiguration.includes(file)),
    ...ffi,
  ])
    if (!commandPaths.includes(file.path))
      throw new Error(`Build command omits input: ${file.path}`);
  return {
    origin: "build-manifest-inputs-match",
    source: { root: source, commit: manifest.source.commit, files: sources },
    assets: { root: assetDirectory, sha256: assets.sha256 },
    compiler,
    binary: executable,
    inputs: {
      entry: inputs.entry,
      configuration,
      implicitConfiguration: nearestConfiguration,
      ffi,
      nativeArchives,
    },
    command,
  };
}

export function binaryRecord(path, knownDependencies = []) {
  const file = fileRecord(path);
  if (!(statSync(file.path).mode & 0o111)) throw new Error("Native binary is not executable");
  const format = execFileSync("file", [file.path], { encoding: "utf8" }).trim();
  if (!format.includes("Mach-O 64-bit executable arm64"))
    throw new Error(`Expected a native macOS arm64 executable: ${format}`);
  const linkage = execFileSync("otool", ["-L", file.path], { encoding: "utf8" });
  const dependencies = linkage
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(" (")[0])
    .filter(Boolean);
  const records = dependencies.map((name) => {
    if (name.startsWith("/System/Library/") || name.startsWith("/usr/lib/"))
      return { name, system: true };
    const known = knownDependencies.find((dependency) => dependency.name === name);
    const candidate =
      known?.path ??
      (name.startsWith("@loader_path/") || name.startsWith("@executable_path/")
        ? join(dirname(file.path), name.slice(name.indexOf("/") + 1))
        : name);
    if (!isAbsolute(candidate) || !existsSync(candidate))
      return { name, system: false, verified: false, reason: "dependency path unresolved" };
    const record = fileRecord(candidate);
    if (known?.sha256 && known.sha256 !== record.sha256)
      throw new Error(`Dynamic dependency hash mismatch: ${name}`);
    return { name, system: false, verified: true, ...record };
  });
  return { ...file, format, dependencies: records };
}
