// A packaged app as a Mac `.app` bundle: `<Label>.app/Contents` with its
// Info.plist (./info-plist.ts), its icon (./app-icon.ts), the executable,
// the app's resources, and the native libraries copied in with their load
// paths rewritten, the whole bundle ad-hoc signed and verified. The native
// library steps are the desktop packager's own
// (scripts/native/package-compiled-desktop.mjs).
import { readFileSync } from "node:fs";
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { AppManifest } from "../../../../sdk/system/apps.ts";
import { APP_TABLE } from "../../../../shell/app-table.ts";
import { LINUX_PROGRAMS } from "../../../../shell/platforms/linux-programs/table.ts";
import { SHIPPED_WRAP_PROJECTS } from "../../../../shell/bundled-wap-catalog.ts";
import { parseProject } from "../../../../sdk/wren/runtime/project-read.ts";
import {
  copyNativeLibrary,
  signBundle,
  verifiedNativeBuild,
} from "../../package-compiled-desktop.mjs";
import { verifiedYogaBuild } from "../yoga/verify-build.ts";
import { infoPlist, type PlistManifest } from "./info-plist.ts";
import { renderAppIcon } from "./app-icon.ts";
import { madeAppRegistryFields } from "../../../../sdk/system/scripting/internal/droplet-manifest.ts";
import { fileURLToPath } from "node:url";
import { repository } from "./build.ts";

const readShipped = () =>
  SHIPPED_WRAP_PROJECTS.map((wap) => ({
    wap,
    file: parseProject(readFileSync(fileURLToPath(wap.url), "utf8")),
  }));
let shipped: ReturnType<typeof readShipped> | undefined;

/** Every shipped `.wap` with its project, read once: a build asks for each
 *  app's in turn. */
export const shippedProjects = () => (shipped ??= readShipped());

/** `manifest` with what it says is otherwise on Linux. */
export const manifestOnLinux = (manifest: AppManifest): AppManifest => ({
  ...manifest,
  ...manifest.onLinux,
});

/** The manifest of app `id`, and the folder it is in; null for a Wrench app.
 *  An app may be another one on Linux (`linux-programs/table.ts`). */
export function packagedApp(
  id: string,
  linux: boolean,
): { readonly manifest: AppManifest; readonly folder: string } | null {
  const app = APP_TABLE[id];
  const program = LINUX_PROGRAMS[id];
  if (program && (linux || !app))
    return { manifest: program, folder: `shell/platforms/linux-programs/${id}` };
  return app ? { manifest: app, folder: `apps/${id}` } : null;
}

/** What the bundle shows of app `id`: its label, icon and the files it
 *  opens, from the same catalog its package is built from. */
export function bundleManifest(
  id: string,
  linux = false,
): PlistManifest & { readonly icon: string } {
  const manifest = packagedApp(id, linux)?.manifest;
  if (manifest)
    return {
      id,
      label: manifest.label,
      icon: manifest.icon ?? "px-app",
      ...(manifest.opens ? { opens: manifest.opens } : {}),
      ...(manifest.openExts ? { openExts: manifest.openExts } : {}),
      ...(manifest.openMimes ? { openMimes: manifest.openMimes } : {}),
      ...(manifest.secondaryOpens ? { secondaryOpens: manifest.secondaryOpens } : {}),
      ...(manifest.scheme ? { scheme: manifest.scheme } : {}),
      ...(manifest.schemes ? { schemes: manifest.schemes } : {}),
    };
  for (const { wap, file } of shippedProjects()) {
    const { project } = file;
    const entry = project.app.entries.find((each) => each.id === id);
    if (!entry) continue;
    const icon = project.icon
      ? project.icon.startsWith("px-")
        ? project.icon
        : `px-${project.icon}`
      : wap.icon;
    // The registry fields the desktop would give it: what it opens and is
    // offered for.
    const { opens, openExts, secondaryOpens } = madeAppRegistryFields(project.app, id);
    return {
      id,
      label: entry.label,
      icon,
      ...(opens ? { opens } : {}),
      ...(openExts ? { openExts } : {}),
      ...(secondaryOpens ? { secondaryOpens } : {}),
    };
  }
  throw new Error("Unknown packaged app: " + id);
}

/** A bundle's version: `explicit` (`--version`) when given, else the
 *  repository's package.json `version`. Neither is an error: a bundle's
 *  version is never invented. */
export function bundleVersion(explicit: string | undefined, packageJson: unknown): string {
  if (explicit !== undefined) {
    if (!explicit) throw new Error("An empty bundle version was given");
    return explicit;
  }
  const version =
    packageJson && typeof packageJson === "object" && "version" in packageJson
      ? packageJson.version
      : undefined;
  if (typeof version === "string" && version) return version;
  throw new Error("package.json has no version: give the bundle one with --version <version>");
}

async function repositoryPackageJson(): Promise<unknown> {
  return JSON.parse(await readFile(join(repository, "package.json"), "utf8"));
}

/** Writes `<out>` (a new `.app`) for app `id`: `executable` as
 *  `Contents/MacOS/<Label>`, `resources` (a directory, or a file) under
 *  `Contents/Resources/app`, `library` (a built libyore-skia.dylib, beside
 *  its manifest.json) and its SDL, and `rtc` and `yoga` (libyore-yoga.dylib,
 *  native layout for a Bun-compiled executable) when given, under
 *  `Contents/Resources/native`; then signs and verifies the bundle. */
export async function bundleApp(options: {
  id: string;
  executable: string;
  resources: string;
  library: string;
  rtc?: string;
  yoga?: string;
  out: string;
  /** The bundle's version; package.json's when absent (one is required). */
  version?: string;
  /** More Info.plist strings (infoPlist's `extra`). */
  info?: Readonly<Record<string, string>>;
}): Promise<void> {
  const out = resolve(options.out);
  if (!out.endsWith(".app")) throw new Error("A bundle's path must end in .app: " + out);
  try {
    await lstat(out);
    throw new Error("Output already exists: " + out);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
  const manifest = bundleManifest(options.id);
  const version = bundleVersion(options.version, await repositoryPackageJson());
  const library = resolve(options.library);
  // A library built from another revision fails here, naming the source
  // that differs, rather than at launch with a missing symbol.
  const record = await verifiedNativeBuild(library);
  // So is a Yoga library built from another bridge or Yoga revision.
  if (options.yoga) await verifiedYogaBuild(resolve(options.yoga));
  await mkdir(dirname(out), { recursive: true });
  const staging = await mkdtemp(join(dirname(out), ".yore-bundle-"));
  const contents = join(staging, "Contents");
  try {
    await mkdir(join(contents, "MacOS"), { recursive: true });
    await mkdir(join(contents, "Resources"), { recursive: true });
    await writeFile(join(contents, "Info.plist"), infoPlist(manifest, version, options.info));
    await writeFile(join(contents, "PkgInfo"), "APPL????");
    await renderAppIcon(manifest.icon, join(contents, "Resources/AppIcon.icns"), library);
    await cp(resolve(options.executable), join(contents, "MacOS", manifest.label));
    await cp(resolve(options.resources), join(contents, "Resources/app"), {
      recursive: true,
      dereference: true,
    });
    const native = join(contents, "Resources/native");
    const copied = new Map<string, string>();
    const packaged = await copyNativeLibrary(library, native, copied);
    if (basename(packaged) !== "libyore-skia.dylib")
      throw new Error("Expected libyore-skia.dylib: " + library);
    await copyNativeLibrary(resolve(dirname(library), record.sdl.path), native, copied);
    if (options.rtc) await copyNativeLibrary(resolve(options.rtc), native, copied);
    if (options.yoga) {
      const yoga = await copyNativeLibrary(resolve(options.yoga), native, copied);
      if (basename(yoga) !== "libyore-yoga.dylib")
        throw new Error("Expected libyore-yoga.dylib: " + options.yoga);
    }
    signBundle(staging);
    await rename(staging, out);
  } catch (error) {
    await rm(staging, { recursive: true, force: true });
    throw error;
  }
}
