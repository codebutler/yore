// Builds the whole of Yore for Linux into a file tree a package holds:
//   bun scripts/native/package-linux-desktop.mjs --out <root> [--jobs <n>] [--keep] [--jit]
//
//   usr/bin/               yore-session, yore-compositor, yore-netd,
//                          yore-share, yore-updates, yore-<app>
//   usr/lib/yore/          Bun, the native libraries, the desktop and its apps:
//                          one program, compiled ahead of time (build-program.ts)
//   usr/share/, etc/       the session, the apps' .desktop files and icons, PAM
//
// The native libraries come from $YORE_LINUX_CACHE (build-skia.sh and
// build-natives.sh). --keep packs a tree that is built already. The Bun that
// runs this builds the package and goes in it: vendor/bun/build-linux.sh's.
// With --jit nothing is compiled, and any Bun will do.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const LINUX = join(repository, "scripts/native/linux");
/** Apps bundled by one process, which holds each one's whole graph. */
const APPS_AT_A_TIME = 6;

/** @param {string} command
 * @param {readonly string[]} args
 * @returns {Promise<void>} */
function run(command, args) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { cwd: repository, stdio: "inherit" });
    child.once("error", fail);
    child.once("close", (code, signal) => {
      if (code === 0) done();
      else fail(new Error(`${command} ${args.join(" ")} ended with ${String(code ?? signal)}`));
    });
  });
}

/** Every file below `folder` (a link is one).
 * @param {string} folder
 * @returns {string[]} */
function filesIn(folder) {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** The program without its comments and indentation. Names are kept, so a
 *  trace from a user's machine still says where it was.
 * @param {string} source */
export function packProgram(source) {
  return new Bun.Transpiler({
    loader: "js",
    target: "bun",
    minifyWhitespace: true,
    deadCodeElimination: false,
    treeShaking: false,
  }).transformSync(source);
}

/** Packs the programs below `folders`; those that are the same are one file.
 * @param {readonly string[]} folders
 * @returns {{ programs: number, files: number, before: number, after: number }} */
export function packPrograms(folders) {
  /** @type {Map<string, string>} */
  const packed = new Map();
  let programs = 0;
  let before = 0;
  let after = 0;
  for (const file of folders.flatMap(filesIn).sort()) {
    if (!file.endsWith(".mjs") || !lstatSync(file).isFile()) continue;
    const source = readFileSync(file, "utf8");
    const text = packProgram(source);
    const hash = createHash("sha256").update(text).digest("hex");
    const next = `${file}.new`;
    const same = packed.get(hash);
    rmSync(next, { force: true });
    if (same === undefined) {
      writeFileSync(next, text, { mode: 0o644 });
      packed.set(hash, file);
      after += Buffer.byteLength(text);
    } else linkSync(same, next);
    renameSync(next, file);
    programs++;
    before += Buffer.byteLength(source);
  }
  return { programs, files: packed.size, before, after };
}

/** What is wrong with the tree: a link to nothing, an entry that starts
 *  nothing, a part that is not there.
 * @param {string} root
 * @returns {string[]} */
export function treeProblems(root) {
  /** @type {string[]} */
  const problems = [];
  const bin = join(root, "usr/bin");
  for (const file of filesIn(root)) {
    if (!lstatSync(file).isSymbolicLink()) continue;
    try {
      if (!realpathSync(file).startsWith(realpathSync(root) + "/"))
        problems.push(`${file} links out of the package`);
    } catch {
      problems.push(`${file} links to nothing`);
    }
  }
  const applications = join(root, "usr/share/applications");
  for (const name of existsSync(applications) ? readdirSync(applications) : []) {
    if (!name.endsWith(".desktop")) continue;
    const command = /^Exec=(\S+)/m.exec(readFileSync(join(applications, name), "utf8"))?.[1];
    if (!command || !existsSync(join(bin, command.replace(/^\/usr\/bin\//, ""))))
      problems.push(`${name} starts ${command ?? "nothing"}, which is not in the package`);
  }
  // A program that is no bundle is in the compiled one.
  const lib = join(root, "usr/lib/yore");
  if (!existsSync(join(lib, "yore.aot")))
    for (const kind of ["apps", "session"])
      for (const name of existsSync(join(lib, kind)) ? readdirSync(join(lib, kind)) : [])
        if (!existsSync(join(lib, kind, name, "main.mjs")))
          problems.push(`${name} has no main.mjs, and there is no yore.aot`);
  for (const part of [
    "usr/bin/yore-session",
    "usr/bin/yore-greeter",
    "usr/lib/yore/login-keyboard",
    "usr/bin/yore-compositor",
    "usr/bin/yore-netd",
    "usr/bin/yore-mounts",
    "usr/bin/yore-search",
    "usr/bin/yore-updates",
    "usr/bin/yore-share",
    "usr/lib/yore/bun",
    "usr/lib/yore/yore-launch",
    "usr/lib/yore/yore-pam-helper",
    "usr/lib/yore/yore-keep",
    "usr/lib/yore/yore-apart",
    "usr/lib/yore/libyore-skia.so",
    "usr/lib/yore/libyore-yoga.so",
    "usr/lib/yore/libyore-rtc.so",
    "usr/lib/yore/libyore-cast.so",
    "usr/lib/yore/libyore-eis.so",
    "usr/lib/yore/llama/llama-server",
    "usr/lib/yore/angle/libEGL.so",
    "usr/lib/yore/angle/libGLESv2.so",
    "usr/lib/yore/libyore-web.so",
    "usr/lib/yore/web/libyore-web-process.so",
    "usr/lib/yore/libyore-fuse.so",
    "usr/lib/yore/engines/libretro",
    "usr/lib/yore/engines/doom",
    "usr/lib/yore/engines/wasm4",
    "usr/lib/yore/engines/flash",
    "usr/lib/yore/engines/milkdrop",
    "usr/lib/yore/engines/presets/cream-of-the-crop.pack",
    "usr/lib/yore/engines/doom1.wad",
    "usr/lib/yore/yore-media",
    "usr/lib/yore/libyore-usb.so",
    // (yore-search reads documents with it, and yore-netd draws their first pages.)
    "usr/lib/yore/assets/vendor/pdfium/pdfium.wasm",
    "usr/lib/udev/rules.d/70-yore-devices.rules",
    "usr/share/wayland-sessions/yore.desktop",
    "usr/share/xdg-desktop-portal/portals/yore.portal",
    "usr/share/xdg-desktop-portal/yore-portals.conf",
    "usr/lib/systemd/system/yore-updates.service",
    "usr/lib/systemd/system/yore-machines.service",
    "usr/lib/yore/yore-machines.nft",
    "usr/lib/udev/rules.d/70-yore-machines.rules",
    "usr/lib/systemd/system/yore-share@.socket",
    "usr/lib/systemd/system/yore-share@.service",
    "usr/lib/systemd/system/yore-share-machines@.socket",
    "usr/lib/systemd/system/yore-share-machines@.service",
    "usr/share/dbus-1/system-services/computer.yore.Updates.service",
    "usr/share/dbus-1/system.d/computer.yore.Updates.conf",
    "usr/share/polkit-1/actions/computer.yore.updates.policy",
    "usr/share/polkit-1/actions/computer.yore.users.policy",
    "usr/lib/yore/yore-users",
    "usr/lib/yore/yore-own-picture",
    "usr/bin/yore-login-screen",
    "usr/lib/yore/greetd/greetd-options",
    "usr/lib/yore/greetd/greetd.conf",
    "usr/lib/tmpfiles.d/yore-login.conf",
    "usr/bin/yore-start-up",
    "usr/lib/yore/start-up/initcpio-install",
    "usr/lib/yore/start-up/initcpio-hook",
    "usr/lib/yore/start-up/hand-over",
    "usr/share/plymouth/themes/yore/yore.script",
    "usr/share/plymouth/themes/yore-dark/yore.script",
    "etc/pam.d/yore",
    "etc/pam.d/yore-check",
    "etc/pam.d/yore-login",
  ])
    if (!existsSync(join(root, part))) problems.push(`${part} is missing`);
  return problems;
}

/** What is wrong with the compiled program, asked with the tree's own Bun for
 *  one it does not hold, from a folder whose configuration it must not read
 *  (yore-launch.c).
 * @param {string} lib
 * @returns {string[]} */
export function programProblems(lib) {
  const folder = mkdtempSync(join(tmpdir(), "yore-linux-hostile-"));
  try {
    writeFileSync(join(folder, ".env"), "YORE_PROGRAM=read-from-dotenv\n");
    writeFileSync(join(folder, "bunfig.toml"), 'preload = ["./preload.js"]\n');
    writeFileSync(join(folder, "preload.js"), 'console.error("the preload ran");\n');
    const env = { ...process.env };
    delete env.YORE_PROGRAM;
    const run = spawnSync(join(lib, "bun"), [`--aot-program-file=${join(lib, "yore.aot")}`], {
      cwd: folder,
      env,
      encoding: "utf8",
      timeout: 60_000,
    });
    const said = `${run.stdout}${run.stderr}`.trim();
    return run.status === 64 && said === 'yore.aot holds no program ""'
      ? []
      : [`yore.aot does not start as it should (${String(run.status ?? run.signal)}): ${said}`];
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Installed size, a file with two names counted once.
 * @param {string} root */
function sizeOf(root) {
  const seen = new Set();
  let bytes = 0;
  for (const file of filesIn(root)) {
    const at = lstatSync(file);
    if (!at.isFile() || seen.has(at.ino)) continue;
    seen.add(at.ino);
    bytes += at.size;
  }
  return bytes;
}

/** @param {readonly string[]} args */
async function main(args) {
  /** @param {string} name */
  const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const out = option("--out");
  if (!out) throw new Error("Expected --out <root>");
  const root = resolve(out);
  const jobs = Math.max(1, Number(option("--jobs") ?? 4));
  const lib = join(root, "usr/lib/yore");
  if (!args.includes("--keep")) {
    if (existsSync(root) && readdirSync(root).length)
      throw new Error(`${root} is not empty: a package holds only what is built now`);
    const jit = args.includes("--jit");
    const help = spawnSync(process.execPath, ["build", "--help"], { encoding: "utf8" });
    if (!jit && !`${help.stdout}${help.stderr}`.includes("--aot-allow-executable-memory"))
      throw new Error(
        `${process.execPath} cannot compile Yore ahead of time: use vendor/bun/build-linux.sh's Bun, or --jit`,
      );
    mkdirSync(root, { recursive: true });
    await run("bash", [join(LINUX, "stage-natives.sh"), root]);
    const work = jit ? null : mkdtempSync(join(tmpdir(), "yore-linux-sources-"));
    const sources = work ? ["--sources", work] : [];
    const { packagedAppIds } = await import("./linux/build-apps.ts");
    const ids = [...packagedAppIds(), "wap"];
    const groups = Array.from({ length: Math.ceil(ids.length / APPS_AT_A_TIME) }, (_, index) =>
      ids.slice(index * APPS_AT_A_TIME, (index + 1) * APPS_AT_A_TIME),
    );
    const library = ["--library", join(lib, "libyore-skia.so")];
    const next = async () => {
      for (let group = groups.shift(); group; group = groups.shift())
        await run(process.execPath, [
          join(LINUX, "build-apps.ts"),
          "--out",
          root,
          ...library,
          ...sources,
          ...group,
        ]);
    };
    await Promise.all(Array.from({ length: jobs }, next));
    await run(process.execPath, [join(LINUX, "build-desktop.ts"), "--out", root, ...sources]);
    if (work) {
      await run(process.execPath, [join(LINUX, "build-program.ts"), ...sources, "--out", root]);
      rmSync(work, { recursive: true, force: true });
    }
  }
  const packed = packPrograms([join(lib, "apps"), join(lib, "session")]);
  const mega = (/** @type {number} */ bytes) => `${(bytes / 1e6).toFixed(0)} MB`;
  console.log(
    `[linux-package] ${String(packed.programs)} programs, ${String(packed.files)} different: ${mega(packed.before)} → ${mega(packed.after)}`,
  );
  const problems = treeProblems(root);
  if (existsSync(join(lib, "yore.aot"))) problems.push(...programProblems(lib));
  const natives = readdirSync(lib).filter((name) => /\.so(\.|$)|^bun$/.test(name));
  for (const file of [...natives, "llama/llama-server", "angle/libGLESv2.so"]) {
    if (!statSync(join(lib, file)).isFile()) continue;
    const { stdout } = spawnSync("ldd", [join(lib, file)], { encoding: "utf8" });
    for (const line of stdout.split("\n"))
      if (line.includes("not found")) problems.push(`${file}: ${line.trim()}`);
  }
  if (problems.length) throw new Error(`The package is not whole:\n  ${problems.join("\n  ")}`);
  console.log(`[linux-package] ${mega(sizeOf(root))} installed`);
}

if (import.meta.main) await main(process.argv.slice(2));
