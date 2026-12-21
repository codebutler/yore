// A packaged app as an iOS `.app` bundle: flat, as iOS wants it —
// `<Label>.app/<Label>` (the executable, made from the iOS Bun template, the
// Skia host, Yoga and SDL linked in), `<Label>.app/app` (the resources the
// launcher reads, bun-ios-launcher.ts), its Info.plist and its app icon
// (Assets.car, app-icon.ts); then signed. The
// Simulator runs an ad-hoc signature; a device needs a signing identity and a
// provisioning profile (`sign`), which this does not choose.
import { execFileSync } from "node:child_process";
import { cp, lstat, mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { compileIosAppIcon } from "./app-icon.ts";
import { bundleVersion } from "./bundle.ts";
import { claimedSchemes, type PlistManifest } from "./info-plist.ts";

/** Where an iOS build runs. */
export type IosTarget = "simulator" | "device";

function escape(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
const entry = (key: string, value: string) =>
  `<key>${escape(key)}</key><string>${escape(value)}</string>`;
const list = (key: string, values: readonly string[]) =>
  `<key>${escape(key)}</key><array>${values.map((value) => `<string>${escape(value)}</string>`).join("")}</array>`;

/** The minimum iOS an executable was linked for (its LC_BUILD_VERSION). */
export function minimumOsOf(otoolLoadCommands: string): string {
  const lines = otoolLoadCommands.split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i]?.includes("LC_BUILD_VERSION")) continue;
    for (const line of lines.slice(i + 1, i + 8)) {
      const match = /^\s*minos\s+(\S+)/.exec(line);
      if (match?.[1]) return match[1];
    }
  }
  throw new Error("The executable has no LC_BUILD_VERSION minimum OS");
}

/** The bundle's Info.plist: an iPhone and iPad app in every orientation
 *  (the window follows a rotation), launched with an empty launch screen. */
export function iosInfoPlist(
  manifest: PlistManifest,
  version: string,
  minimumOs: string,
  target: IosTarget,
): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(manifest.id)) throw new Error("Invalid app ID: " + manifest.id);
  const lines = [
    entry("CFBundleDevelopmentRegion", "en"),
    entry("CFBundleExecutable", manifest.label),
    entry("CFBundleIdentifier", `computer.yore.${manifest.id}`),
    entry("CFBundleInfoDictionaryVersion", "6.0"),
    entry("CFBundleName", manifest.label),
    entry("CFBundleDisplayName", manifest.label),
    entry("CFBundlePackageType", "APPL"),
    entry("CFBundleShortVersionString", version),
    entry("CFBundleVersion", version),
    list("CFBundleSupportedPlatforms", [target === "simulator" ? "iPhoneSimulator" : "iPhoneOS"]),
    "<key>LSRequiresIPhoneOS</key><true/>",
    entry("MinimumOSVersion", minimumOs),
    "<key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>",
    "<key>UILaunchScreen</key><dict/>",
    "<key>UIApplicationSupportsIndirectInputEvents</key><true/>",
    list("UISupportedInterfaceOrientations", [
      "UIInterfaceOrientationPortrait",
      "UIInterfaceOrientationLandscapeLeft",
      "UIInterfaceOrientationLandscapeRight",
    ]),
    list("UISupportedInterfaceOrientations~ipad", [
      "UIInterfaceOrientationPortrait",
      "UIInterfaceOrientationPortraitUpsideDown",
      "UIInterfaceOrientationLandscapeLeft",
      "UIInterfaceOrientationLandscapeRight",
    ]),
    `<key>CFBundleURLTypes</key><array><dict>${[
      entry("CFBundleURLName", `computer.yore.${manifest.id}`),
      entry("CFBundleTypeRole", "Viewer"),
      list("CFBundleURLSchemes", claimedSchemes(manifest)),
    ].join("")}</dict></array>`,
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${lines.join("\n")}
</dict></plist>
`;
}

/** What draws an iOS bundle's app icon: its `glyph` (a manifest `px-*`
 *  name), and `library`, a native Skia library of the build host's (a macOS
 *  libyore-skia.dylib), which draws an SVG glyph. */
export interface IosAppIcon {
  readonly glyph: string;
  readonly library: string;
}

/** The macOS Skia library an iOS build draws its app icon with: `flag`
 *  (`--icon-library`), else `YORE_SKIA_FFI_LIBRARY`; none leaves the bundle
 *  without an icon. */
export function iosIconLibrary(flag: string | undefined): string | undefined {
  const library = flag ?? process.env["YORE_SKIA_FFI_LIBRARY"];
  return library ? resolve(library) : undefined;
}

/** Writes `out` (a new `.app`) for `manifest` (an app's, bundle.ts's
 *  bundleManifest, or the desktop's) from `executable` and `resources`,
 *  with `icon` as its app icon (none, with a warning, without one: the
 *  build host has no Skia to draw it), then signs it: ad hoc, or with `sign` (a
 *  codesign identity) for a device. */
export async function bundleIosApp(options: {
  manifest: PlistManifest;
  executable: string;
  resources: string;
  out: string;
  target: IosTarget;
  version: string;
  icon?: IosAppIcon;
  sign?: string;
}): Promise<void> {
  const out = resolve(options.out);
  if (!out.endsWith(".app")) throw new Error("A bundle's path must end in .app: " + out);
  try {
    await lstat(out);
    throw new Error("Output already exists: " + out);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
  }
  if (options.target === "device" && !options.sign)
    throw new Error("A device build is signed with an identity: give --sign <identity>");
  const { manifest } = options;
  const version = bundleVersion(options.version, null);
  const executable = resolve(options.executable);
  const minimumOs = minimumOsOf(execFileSync("otool", ["-l", executable], { encoding: "utf8" }));
  await mkdir(dirname(out), { recursive: true });
  const staging = await mkdtemp(join(dirname(out), ".yore-ios-bundle-"));
  const app = join(staging, `${manifest.label}.app`);
  try {
    await mkdir(app);
    await writeFile(
      join(app, "Info.plist"),
      iosInfoPlist(manifest, version, minimumOs, options.target),
    );
    await cp(executable, join(app, manifest.label));
    await cp(resolve(options.resources), join(app, "app"), {
      recursive: true,
      dereference: true,
    });
    if (options.icon)
      await compileIosAppIcon(options.icon.glyph, app, options.icon.library, {
        target: options.target,
        minimumOs,
      });
    else
      console.warn(
        `[ios-bundle] ${manifest.label}.app has no app icon: give --icon-library <a macOS libyore-skia.dylib> (or YORE_SKIA_FFI_LIBRARY) to draw it`,
      );
    execFileSync("plutil", ["-lint", join(app, "Info.plist")], { stdio: "ignore" });
    execFileSync("codesign", ["--force", "--sign", options.sign ?? "-", "--timestamp=none", app]);
    execFileSync("codesign", ["--verify", "--strict", app]);
    await rename(app, out);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
