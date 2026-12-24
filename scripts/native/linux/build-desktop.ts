// Builds the desktop itself for Linux, beside the apps (build-apps.ts), into
// the same tree:
//   bun scripts/native/linux/build-desktop.ts --out <root> [--sources <folder>]
//
//   usr/lib/yore/session/compositor/   main.mjs and its workers (with --sources,
//                                      their source goes there: build-program.ts)
//   usr/lib/yore/assets/               what it reads, shared with the apps
//   usr/bin/yore-compositor            a link to yore-launch
//   usr/lib/yore/session/netd/         yore-netd, YoreNet's own process
//   usr/lib/yore/session/mounts/       yore-mounts, the file servers'
//   usr/lib/yore/session/share/        yore-share, the file server
//   usr/lib/yore/session/search/       yore-search, what is in files
//   usr/lib/yore/session/updates/      yore-updates, which installs updates (root)
//   usr/bin/yore-session               the login session around it
//   usr/bin/yore-greeter               the login screen, for greetd (yore-login-screen on)
//   usr/share/wayland-sessions/        what a login manager offers
//
// Its graph holds no app: they are other programs' (check below).
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { compiledResourcePaths } from "../compiled-resource-paths.mjs";
import { audioTaskModules } from "../scriptc/standalone/audio-tasks.ts";
import {
  AUDIO_GRAPH_WORKER,
  audioGraphWorkerEntry,
  bundleBunModuleWorkers,
  bundleBunPainterWorker,
  bundleBunSvgRasterWorker,
  holdsWebAssembly,
  packagedResourceRootLines,
  sharedUiAssets,
  stageBundleAssets,
} from "../scriptc/standalone/build-app.ts";
import { repository } from "../scriptc/standalone/build.ts";
import { moduleWorkerEntryName, packagedWorkers } from "../scriptc/standalone/module-workers.ts";
import { painterWorkerModules } from "../scriptc/standalone/painter-workers.ts";
import { writeProgramSource } from "./build-program.ts";
import { shareAssets } from "./share-assets.ts";

const LAUNCHER = "scripts/native/linux/desktop-launcher.ts";
const DESKTOP = ["scripts/native/linux/desktop.ts", "scripts/native/system-worker-factories.ts"];

/** Files that what yore-netd starts reads: Wren, for the scripts in the pages of
 *  the user's web site, and PDFium, for the pictures neighbors ask for. */
const NETD_FILES = ["vendor/wren/wren.wasm", "vendor/pdfium/pdfium.wasm"];

/** The folders of what the shell names at run time, not from its code. */
const CONTENT = ["fonts", "img", "sounds"];
/** What a new home folder is given (shell/system-defaults.ts). */
const HOME = ["music", "documents", "roms", "apps/wrench/samples"];

function contentFiles(): string[] {
  return [...CONTENT, ...HOME]
    .filter((folder) => existsSync(join(repository, folder)))
    .flatMap((folder) =>
      readdirSync(join(repository, folder), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && !entry.name.startsWith("."))
        .map((entry) => relative(repository, join(entry.parentPath, entry.name))),
    );
}

/** A process of the system's own (`yore-<name>`, <name>-launcher.ts): one module,
 *  the workers it starts, the files they read, and no app or window in it. (What
 *  draws a file for a neighbor is in yore-netd's, for a process of its own.) */
async function buildService(
  usr: string,
  name: string,
  sources?: string,
  files: readonly string[] = [],
): Promise<void> {
  const out = join(usr, "lib/yore/session", name);
  const launcher = join(repository, `scripts/native/linux/${name}-launcher.ts`);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const folder = sources
    ? join(sources, name, "source")
    : mkdtempSync(join(tmpdir(), `yore-linux-${name}-`));
  mkdirSync(folder, { recursive: true });
  // The renderer's are named in what a service imports, and it shows nothing.
  const programs = packagedWorkers([relative(repository, launcher)], []).programs.filter(
    (program) => !program.startsWith("sdk/platform/renderer/"),
  );
  const workers: ReadonlyMap<string, string> = new Map(
    programs.map((program) => [program, moduleWorkerEntryName(program)]),
  );
  const entry = join(folder, "main.ts");
  writeFileSync(
    entry,
    workers.size
      ? [
          ...packagedResourceRootLines("linux"),
          `await import(${JSON.stringify(launcher)});`,
          "",
        ].join("\n")
      : `import ${JSON.stringify(launcher)};\n`,
  );
  const build = await Bun.build({
    entrypoints: [entry],
    target: "bun",
    format: "esm",
    outdir: out,
    naming: "main.mjs",
    metafile: true,
    plugins: [compiledResourcePaths(repository, workers)],
  });
  if (!build.success) throw new Error(build.logs.map(String).join("\n"));
  if (sources) {
    rmSync(join(out, "main.mjs"));
    writeProgramSource(folder, {
      entry: "main.ts",
      named: [],
      painters: [],
      tasks: [],
      workers: programs,
      webAssembly: files.filter((path) => holdsWebAssembly(path)),
    });
  } else {
    await bundleBunModuleWorkers(folder, workers, repository, new Map(), "linux");
    for (const file of workers.values()) cpSync(join(folder, file), join(out, file));
    rmSync(folder, { recursive: true });
  }
  if (files.length) {
    const resources = mkdtempSync(join(tmpdir(), `yore-linux-${name}-files-`));
    try {
      stageBundleAssets(repository, resources, [...files]);
      shareAssets(resources, join(usr, "lib/yore/assets"));
    } finally {
      rmSync(resources, { recursive: true, force: true });
    }
  }
  symlinkSync("../../bun", join(out, `yore-${name}`));
  mkdirSync(join(usr, "bin"), { recursive: true });
  const command = join(usr, "bin", `yore-${name}`);
  rmSync(command, { force: true });
  symlinkSync("../lib/yore/yore-launch", command);
  const inputs = Object.keys(build.metafile?.inputs ?? {});
  const drawn = inputs.filter((path) =>
    /(?:^|\/)(?:apps\/[^/]+\/(?:index|view)|renderer\/)/.test(path),
  );
  console.log(`[linux-desktop] yore-${name}: ${String(inputs.length)} modules`);
  if (drawn.length)
    console.warn(`[linux-desktop] yore-${name} carries ${drawn.slice(0, 5).join(", ")}`);
}

export async function buildLinuxDesktop(root: string, sources?: string): Promise<void> {
  const usr = join(resolve(root), "usr");
  const lib = join(usr, "lib/yore");
  const out = join(lib, "session/compositor");
  const work = sources
    ? join(sources, "compositor")
    : mkdtempSync(join(tmpdir(), "yore-linux-desktop-"));
  if (sources) rmSync(work, { recursive: true, force: true });
  try {
    const source = join(work, "source");
    const resources = join(work, "resources");
    mkdirSync(source, { recursive: true });
    mkdirSync(resources, { recursive: true });
    const painters = painterWorkerModules(DESKTOP);
    const tasks = audioTaskModules(DESKTOP);
    const packaged = packagedWorkers(DESKTOP, [...painters, ...tasks]);
    const workers: ReadonlyMap<string, string> = new Map(
      packaged.programs.map((program) => [program, moduleWorkerEntryName(program)]),
    );
    console.log(
      `[linux-desktop] ${String(painters.length)} painter programs, ${String(tasks.length)} audio tasks, ${String(workers.size)} module workers`,
    );
    stageBundleAssets(repository, resources, [
      ...sharedUiAssets(),
      ...contentFiles(),
      ...packaged.files,
      ...packaged.folders.flatMap((folder) => folder.files),
    ]);
    await bundleBunSvgRasterWorker(source);
    await bundleBunPainterWorker(source, painters, workers, "linux");
    await bundleBunModuleWorkers(
      source,
      workers,
      repository,
      new Map([[AUDIO_GRAPH_WORKER, audioGraphWorkerEntry(tasks)]]),
      "linux",
    );
    const entry = join(source, "main.ts");
    writeFileSync(
      entry,
      [
        ...packagedResourceRootLines("linux"),
        `const { runLinuxDesktopProcess } = await import(${JSON.stringify(join(repository, LAUNCHER))});`,
        "await runLinuxDesktopProcess();",
        "",
      ].join("\n"),
    );
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    const build = await Bun.build({
      entrypoints: [entry],
      target: "bun",
      format: "esm",
      outdir: out,
      naming: "main.mjs",
      metafile: true,
      plugins: [compiledResourcePaths(repository, workers)],
    });
    if (!build.success) throw new Error(build.logs.map(String).join("\n"));
    if (build.outputs.length !== 1)
      throw new Error(`The desktop bundled to ${String(build.outputs.length)} files, not one`);
    const named = ["svg-raster-worker.mjs", "painter-worker.mjs"];
    if (sources) {
      // Built above all the same: its graph is checked below.
      rmSync(join(out, "main.mjs"));
      writeProgramSource(source, {
        entry: basename(entry),
        named,
        painters,
        tasks,
        workers: [...workers.keys()],
        webAssembly: packaged.files.filter((path) => holdsWebAssembly(path)),
      });
    } else
      for (const name of [...named, ...workers.values()])
        cpSync(join(source, name), join(out, name));
    shareAssets(resources, join(lib, "assets"));
    symlinkSync("../../bun", join(out, "yore-compositor"));
    mkdirSync(join(usr, "bin"), { recursive: true });
    const command = join(usr, "bin/yore-compositor");
    rmSync(command, { force: true });
    symlinkSync("../lib/yore/yore-launch", command);
    const session = join(repository, "scripts/native/linux/session");
    for (const [name, to] of [
      ["yore-session", "bin/yore-session"],
      ["yore-greeter", "bin/yore-greeter"],
      ["login-keyboard", "lib/yore/login-keyboard"],
      ["yore-login-screen", "bin/yore-login-screen"],
      ["greetd-options", "lib/yore/greetd/greetd-options"],
      ["greetd.conf", "lib/yore/greetd/greetd.conf"],
      ["yore-login.conf", "lib/tmpfiles.d/yore-login.conf"],
      ["../start-up/yore-start-up", "bin/yore-start-up"],
      ["../start-up/hand-over", "lib/yore/start-up/hand-over"],
      ["../start-up/disk-check", "lib/yore/start-up/disk-check"],
      ["../start-up/grub", "lib/yore/start-up/grub"],
      ["../start-up/mkinitcpio.conf", "lib/yore/start-up/mkinitcpio.conf"],
      ["../start-up/plymouth-quit.conf", "lib/yore/start-up/plymouth-quit.conf"],
      ["../start-up/plymouth-quit-wait.conf", "lib/yore/start-up/plymouth-quit-wait.conf"],
      ["../start-up/yore-hand-over.service", "lib/systemd/system/yore-hand-over.service"],
      ["../start-up/yore-disk-check.socket", "lib/systemd/system/yore-disk-check.socket"],
      ["../start-up/yore-disk-check@.service", "lib/systemd/system/yore-disk-check@.service"],
      ["../start-up/initcpio-install", "lib/yore/start-up/initcpio-install"],
      ["../start-up/initcpio-hook", "lib/yore/start-up/initcpio-hook"],
      ["../start-up/yore-start-up.hook", "share/libalpm/hooks/95-yore-start-up.hook"],
      ["yore.desktop", "share/wayland-sessions/yore.desktop"],
      ["yore.portal", "share/xdg-desktop-portal/portals/yore.portal"],
      ["yore-portals.conf", "share/xdg-desktop-portal/yore-portals.conf"],
      ["yore-session.target", "lib/systemd/user/yore-session.target"],
      ["yore-netd.service", "lib/systemd/user/yore-netd.service"],
      ["yore-netd-away.service", "lib/systemd/user/yore-netd-away.service"],
      ["computer.yore.YoreNet.service", "share/dbus-1/services/computer.yore.YoreNet.service"],
      ["yore-mounts.service", "lib/systemd/user/yore-mounts.service"],
      ["yore-devices.service", "lib/systemd/user/yore-devices.service"],
      ["yore-unsent.service", "lib/systemd/user/yore-unsent.service"],
      ["70-yore-devices.rules", "lib/udev/rules.d/70-yore-devices.rules"],
      ["yore-search.service", "lib/systemd/user/yore-search.service"],
      ["yore-search-look.service", "lib/systemd/user/yore-search-look.service"],
      ["yore-search-look.timer", "lib/systemd/user/yore-search-look.timer"],
      ["computer.yore.Search.service", "share/dbus-1/services/computer.yore.Search.service"],
      [
        "computer.yore.FileServers.service",
        "share/dbus-1/services/computer.yore.FileServers.service",
      ],
      ["yore-updates.service", "lib/systemd/system/yore-updates.service"],
      ["yore-machines.service", "lib/systemd/system/yore-machines.service"],
      ["yore-machines.nft", "lib/yore/yore-machines.nft"],
      ["70-yore-machines.rules", "lib/udev/rules.d/70-yore-machines.rules"],
      ["yore-share@.socket", "lib/systemd/system/yore-share@.socket"],
      ["yore-share@.service", "lib/systemd/system/yore-share@.service"],
      ["yore-share-machines@.socket", "lib/systemd/system/yore-share-machines@.socket"],
      ["yore-share-machines@.service", "lib/systemd/system/yore-share-machines@.service"],
      [
        "computer.yore.Updates.service",
        "share/dbus-1/system-services/computer.yore.Updates.service",
      ],
      ["computer.yore.Updates.conf", "share/dbus-1/system.d/computer.yore.Updates.conf"],
      ["computer.yore.updates.policy", "share/polkit-1/actions/computer.yore.updates.policy"],
      ["computer.yore.users.policy", "share/polkit-1/actions/computer.yore.users.policy"],
      ["yore-users", "lib/yore/yore-users"],
      ["yore-own-picture", "lib/yore/yore-own-picture"],
    ] as const) {
      mkdirSync(dirname(join(usr, to)), { recursive: true });
      cpSync(join(session, name), join(usr, to));
    }
    await buildService(usr, "netd", sources, NETD_FILES);
    await buildService(usr, "mounts", sources);
    await buildService(usr, "search", sources, ["vendor/pdfium/pdfium.wasm"]);
    await buildService(usr, "updates", sources);
    await buildService(usr, "share", sources);
    // The pictures of the start, light and dark, for each scale of the login.
    const startUp = join(repository, "scripts/native/linux/start-up");
    for (const look of ["yore", "yore-dark"]) {
      const themes = join(usr, "share/plymouth/themes");
      for (const name of [look, `${look}-1.5`, `${look}-2`])
        cpSync(join(startUp, name), join(themes, name), { recursive: true });
      cpSync(join(startUp, "yore/yore.script"), join(themes, look, "yore.script"));
    }
    const inputs = Object.keys(build.metafile?.inputs ?? {});
    const apps = inputs.filter((path) => /(?:^|\/)apps\/[^/]+\/(?:index|view)\.tsx?$/.test(path));
    if (apps.length)
      throw new Error(`The desktop carries app code: ${apps.slice(0, 5).join(", ")}`);
    console.log(`[linux-desktop] ${String(inputs.length)} modules`);
  } finally {
    rmSync(sources ? join(work, "resources") : work, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const out = args[args.indexOf("--out") + 1];
  if (!args.includes("--out") || !out) throw new Error("Expected --out <root>");
  const sources = args.includes("--sources") ? args[args.indexOf("--sources") + 1] : undefined;
  await buildLinuxDesktop(out, sources && resolve(sources));
}
