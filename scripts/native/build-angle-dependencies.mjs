// Bun build-time tooling. Sources, tools and libraries stay in an external cache.
import { z } from "zod";
import pin from "../../vendor/angle/manifest.json";
import linux from "../../vendor/angle/linux.json";
import { verifyAngleArtifacts } from "../../sdk/platform/native/webgl/artifacts.ts";
export { verifyAngleArtifacts };

const source = new URL("../../vendor/angle/", import.meta.url);
/** @param {Parameters<Bun.CryptoHasher["update"]>[0]} bytes */
export const digest = (bytes) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
/** @param {string} path */
const hash = async (path) => digest(await Bun.file(path).arrayBuffer());
/** @param {string[]} cmd @param {string} [cwd] */
const run = (cmd, cwd) => {
  const result = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (!result.success)
    throw new Error(
      `${String(cmd[0])} failed (${String(result.exitCode)}): ${result.stderr.toString()}`,
    );
  return result.stdout.toString().trim();
};
/** @param {string} directory @param {...string} args */
const git = (directory, ...args) => run(["git", "-C", directory, ...args]);
/** @param {string} path */
const exists = async (path) => Bun.file(path).exists();
/** @param {string} path @param {string} expected */
const checkedHash = async (path, expected) => {
  if ((await hash(path)) !== expected) throw new Error(`Changed ANGLE input: ${path}`);
};

/** @param {unknown} path */ export function absoluteCache(path) {
  if (
    typeof path !== "string" ||
    !path.startsWith("/") ||
    /^\/+$/u.test(path) ||
    path.includes("\0")
  )
    throw new Error("ANGLE cache must be an absolute external directory");
  const result = path.replace(/\/+$/, "");
  if (result.split("/").some((part) => part === "." || part === ".."))
    throw new Error("ANGLE cache must not contain dot path segments");
  const repository = decodeURIComponent(new URL("../../", import.meta.url).pathname).replace(
    /\/$/,
    "",
  );
  if (result === repository || result.startsWith(repository + "/"))
    throw new Error("ANGLE sources and binaries must stay outside the repository");
  return result;
}

/** @param {string} directory @param {string} repository @param {string} commit @param {boolean} fetchAllowed */
// Async API converts acquisition failures into rejected promises for existing callers.
// oxlint-disable-next-line typescript/require-await
export async function prepareAngleCheckout(directory, repository, commit, fetchAllowed) {
  let head;
  try {
    if (git(directory, "rev-parse", "--show-toplevel") !== run(["realpath", directory]))
      throw new Error("ANGLE dependency is not an independent checkout");
    head = git(directory, "rev-parse", "HEAD");
  } catch {
    if (!fetchAllowed) throw new Error(`Offline ANGLE cache lacks checkout: ${directory}`);
    // Do not replace an unknown or interrupted checkout. A new cache is cheap;
    // user-owned sources are not ours to reset or clean.
    run(["sh", "-c", 'test ! -e "$1" || test -z "$(ls -A "$1")"', "sh", directory]);
    run(["mkdir", "-p", directory]);
    run(["git", "init", directory]);
    git(directory, "fetch", "--depth=1", repository, commit);
    git(directory, "checkout", "--detach", "FETCH_HEAD");
    head = git(directory, "rev-parse", "HEAD");
  }
  if (head !== commit || git(directory, "status", "--porcelain", "--untracked-files=no"))
    throw new Error(`ANGLE checkout must be clean at ${commit}: ${directory}`);
}

/** @param {string} cache @param {"gn" | "clang"} name @param {typeof pin.gn | typeof pin.clang} spec @param {boolean} fetchAllowed */
async function tool(cache, name, spec, fetchAllowed) {
  if (name === "gn" && !("executableSha256" in spec)) throw new Error("Invalid GN tool pin");
  if (name === "clang" && !("objdump" in spec)) throw new Error("Invalid compiler tool pin");
  const directory = `${cache}/tools/${name}`;
  const receiptPath = `${directory}/verified-tool.json`;
  if (!(await exists(receiptPath))) {
    if (!fetchAllowed) throw new Error(`Offline ANGLE cache lacks ${name}; use --fetch explicitly`);
    // Publication is directory-atomic. A failed acquisition leaves its scratch
    // directory intact for diagnosis, never a completed tool receipt.
    const staging = `${directory}.stage-${crypto.randomUUID()}`;
    run(["mkdir", "-p", staging]);
    const archive = `${staging}/download`;
    run(["curl", "-fL", spec.url, "-o", archive]);
    await checkedHash(archive, spec.sha256);
    const unpacked = `${staging}/unpacked`;
    run(["mkdir", "-p", unpacked]);
    if (name === "gn") run(["unzip", "-q", archive, "-d", unpacked]);
    else {
      if (!("objdump" in spec)) throw new Error("Invalid compiler tool pin");
      run(["tar", "-xf", archive, "-C", unpacked]);
      const extra = `${staging}/objdump`;
      run(["curl", "-fL", spec.objdump.url, "-o", extra]);
      await checkedHash(extra, spec.objdump.sha256);
      run(["tar", "-xf", extra, "-C", unpacked]);
      await Bun.write(`${unpacked}/cr_build_revision`, spec.version + "\n");
    }
    /** @type {Record<string,string>} */
    const files = {};
    for await (const path of new Bun.Glob("**/*").scan({
      cwd: unpacked,
      dot: true,
      onlyFiles: true,
    }))
      files[path] = await hash(`${unpacked}/${path}`);
    /** @type {Record<string,string>} */
    const links = {};
    for (const path of run(["find", unpacked, "-type", "l", "-print"]).split("\n").filter(Boolean))
      links[path.slice(unpacked.length + 1)] = run(["readlink", path]);
    await Bun.write(
      `${unpacked}/verified-tool.json`,
      JSON.stringify({ schema: 2, archive: digest(JSON.stringify(spec)), files, links }),
    );
    // Refuse overwrite: even an incomplete existing tool directory
    // requires a deliberately new cache, not destructive recovery.
    run(["sh", "-c", 'test ! -e "$1"', "sh", directory]);
    run(["mv", unpacked, directory]);
    run(["rm", "-rf", staging]);
  }
  /** @type {unknown} */
  const rawReceipt = await Bun.file(receiptPath).json();
  const receiptResult = z
    .looseObject({
      schema: z.literal(2),
      archive: z.string(),
      files: z.record(z.string(), z.string()),
      links: z.record(z.string(), z.string()),
    })
    .safeParse(rawReceipt);
  if (!receiptResult.success) throw new Error(`Stale ANGLE ${name} tool receipt`);
  const receipt = receiptResult.data;
  if (receipt.archive !== digest(JSON.stringify(spec)) || Object.keys(receipt.files).length === 0)
    throw new Error(`Stale ANGLE ${name} tool receipt`);
  for (const [path, expected] of Object.entries(receipt.files)) {
    if (path.startsWith("/") || path.split("/").includes(".."))
      throw new Error("Invalid tool path");
    await checkedHash(`${directory}/${path}`, expected);
  }
  for (const [path, target] of Object.entries(receipt.links)) {
    if (path.startsWith("/") || path.split("/").includes(".."))
      throw new Error("Invalid tool link path");
    if (run(["readlink", `${directory}/${path}`]) !== target)
      throw new Error(`Changed ANGLE tool link: ${path}`);
  }
  if ("executableSha256" in spec) await checkedHash(`${directory}/gn`, spec.executableSha256);
  else if ((await Bun.file(`${directory}/cr_build_revision`).text()).trim() !== spec.version)
    throw new Error("ANGLE compiler revision mismatch");
  return directory;
}

/** @param {string} angle @param {Record<string, string>} dependencies @param {boolean} fetchAllowed */
async function prepareDependencies(angle, dependencies, fetchAllowed) {
  // Parents precede nested dependencies (JSONcpp's source is a separate repo).
  for (const [path, value] of Object.entries(dependencies).sort(([a], [b]) => a.localeCompare(b))) {
    const at = value.lastIndexOf("@");
    await prepareAngleCheckout(
      `${angle}/${path}`,
      value.slice(0, at),
      value.slice(at + 1),
      fetchAllowed,
    );
  }
}

/** Standard gclient-generated feature values, never source patches.
 *  @param {string} angle */
const writeGclientArgs = (angle) =>
  Bun.write(
    `${angle}/build/config/gclient_args.gni`,
    [
      "checkout_angle_cl_deps",
      "checkout_angle_dawn_deps",
      "checkout_angle_internal",
      "checkout_angle_mesa",
      "checkout_angle_partition_alloc",
      "checkout_angle_restricted_traces",
      "generate_location_tags",
    ]
      .map((key) => `${key} = false\n`)
      .join(""),
  );

/** The pinned sources alone, with what a Linux build needs beside them:
 *  scripts/native/linux/build-angle.sh builds them there. Answers ANGLE's folder.
 *  @param {{cache:unknown,fetch?:boolean}} options */
export async function prepareAngleSources({ cache: cacheInput, fetch: fetchAllowed = false }) {
  const cache = absoluteCache(cacheInput);
  run(["mkdir", "-p", cache]);
  const angle = `${run(["realpath", cache])}/angle`;
  await prepareAngleCheckout(angle, pin.repository, pin.commit, fetchAllowed);
  await prepareDependencies(angle, { ...pin.dependencies, ...linux.dependencies }, fetchAllowed);
  await writeGclientArgs(angle);
  return angle;
}

/** @param {{cache:unknown,fetch?:boolean,build?:boolean,jobs?:number}} options */
export async function buildAngle({
  cache: cacheInput,
  fetch: fetchAllowed = false,
  build = false,
  jobs = 4,
}) {
  let cache = absoluteCache(cacheInput);
  run(["mkdir", "-p", cache]);
  cache = run(["realpath", cache]);
  const insideRepository = Bun.spawnSync(["git", "-C", cache, "rev-parse", "--show-toplevel"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (insideRepository.success) throw new Error("ANGLE cache must be outside Git worktrees");
  if (run(["uname", "-sm"]) !== "Darwin arm64") throw new Error("ANGLE Metal requires macOS arm64");
  if (!Number.isSafeInteger(jobs) || jobs < 1 || jobs > 64)
    throw new Error("Invalid ANGLE job count");
  const args = await Bun.file(new URL("native.gn", source)).text();
  if (digest(args) !== pin.argsSha256) throw new Error("ANGLE GN configuration hash mismatch");
  const angle = `${cache}/angle`;
  await prepareAngleCheckout(angle, pin.repository, pin.commit, fetchAllowed);
  await prepareDependencies(angle, pin.dependencies, fetchAllowed);
  const gn = `${await tool(cache, "gn", pin.gn, fetchAllowed)}/gn`;
  const clang = await tool(cache, "clang", pin.clang, fetchAllowed);
  if (!build) {
    const directory = await verifyAngleArtifacts(cache);
    console.log(`Verified ANGLE Metal: ${directory}`);
    return directory;
  }
  await writeGclientArgs(angle);
  // GN accepts JSON string escaping for absolute paths including spaces.
  const effectiveArgs = args + `clang_base_path = ${JSON.stringify(clang)}\n`;
  await Bun.write(`${angle}/out/YoreMetal/args.gn`, effectiveArgs);
  const toolchain = {
    clang: run([`${clang}/bin/clang`, "--version"]),
    xcode: run(["xcodebuild", "-version"]),
    sdk: run(["xcrun", "--sdk", "macosx", "--show-sdk-version"]),
    metal: run(["xcrun", "metal", "--version"]),
    ninja: run(["ninja", "--version"]),
  };
  console.log("Generating ANGLE Metal build...");
  run([gn, "gen", "out/YoreMetal", "--fail-on-unused-args"], angle);
  console.log(`Compiling ANGLE Metal (${String(jobs)} jobs)...`);
  const child = Bun.spawn(["ninja", "-C", "out/YoreMetal", "-j", String(jobs), ...pin.targets], {
    cwd: angle,
    stdout: "inherit",
    stderr: "inherit",
  });
  if ((await child.exited) !== 0) throw new Error("ANGLE Metal build failed");
  /** @type {Record<string,string>} */
  const libraries = {};
  for (const name of ["libEGL.dylib", "libGLESv2.dylib"])
    libraries[name] = await hash(`${angle}/out/YoreMetal/${name}`);
  const record = {
    schema: 1,
    sourceCommit: pin.commit,
    pinSha256: digest(JSON.stringify(pin)),
    argsSha256: pin.argsSha256,
    effectiveArgsSha256: digest(effectiveArgs),
    toolchain,
    libraries,
  };
  const staging = `${cache}/verified-manifest.${crypto.randomUUID()}.json`;
  await Bun.write(staging, JSON.stringify(record, null, 2) + "\n");
  run(["mv", staging, `${cache}/verified-manifest.json`]);
  return verifyAngleArtifacts(cache);
}

if (import.meta.main) {
  /** @type {{cache:unknown,fetch?:boolean,build?:boolean,jobs?:number}} */
  const options = { cache: undefined };
  let sources = false;
  const args = Bun.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--fetch") options.fetch = true;
    else if (arg === "--build") options.build = true;
    else if (arg === "--sources") sources = true;
    else if (arg === "--cache") options.cache = args[++i];
    else if (arg === "--jobs") options.jobs = Number(args[++i]);
    else throw new Error(`Unknown ANGLE build argument: ${String(arg)}`);
  }
  console.log(await (sources ? prepareAngleSources(options) : buildAngle(options)));
}
