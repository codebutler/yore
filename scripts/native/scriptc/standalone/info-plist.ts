// A packaged app's Info.plist, from its manifest: its bundle id, name and
// version, and the files it opens as CFBundleDocumentTypes. A Yore app never
// claims to be the system's default for a type: every type it lists is an
// Alternate handler, so it shows under Open With and changes nobody's
// default.
import type { AppManifest } from "../../../../sdk/system/apps.ts";

/** What the plist reads of a manifest (a whole AppManifest is one). */
export type PlistManifest = Pick<
  AppManifest,
  "label" | "opens" | "openExts" | "openMimes" | "secondaryOpens"
> & { readonly id: string };

/** Yore's record kinds that name what a record is, not its file name
 *  (sdk/system/files/internal/user-fs.ts): an `opens` code among them has no
 *  extension to declare. Every other code (`txt`, `wap`, `page`) is the
 *  extension of the documents it opens. */
const RECORD_KINDS: ReadonlySet<string> = new Set([
  "folder",
  "alias",
  "note",
  "image",
  "music",
  "movie",
  "file",
]);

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

/** The file extensions `manifest` opens, lowercased, without a dot, once
 *  each, in manifest order. */
export function openedExtensions(manifest: PlistManifest): string[] {
  const out = new Set<string>();
  const add = (extension: string) => {
    const normal = extension.toLowerCase().replace(/^\.+/, "");
    if (normal) out.add(normal);
  };
  const code = (value: string) => {
    if (!RECORD_KINDS.has(value)) add(value);
  };
  for (const value of manifest.opens ?? []) code(value);
  for (const value of manifest.openExts ?? []) add(value);
  for (const matcher of manifest.secondaryOpens ?? []) {
    if (typeof matcher === "string") code(matcher);
    else for (const extension of matcher.ext ?? []) add(extension);
  }
  return [...out];
}

/** The app's Info.plist (XML): bundle id `computer.yore.<id>`, its label as
 *  its name, `version`, the camera and microphone usage descriptions every
 *  Yore app carries, and one Alternate document type for what it opens. */
export function infoPlist(manifest: PlistManifest, version: string): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(manifest.id)) throw new Error("Invalid app ID: " + manifest.id);
  const extensions = openedExtensions(manifest);
  const mimes = [...new Set(manifest.openMimes ?? [])];
  const documents =
    extensions.length || mimes.length
      ? `<key>CFBundleDocumentTypes</key><array><dict>${[
          entry("CFBundleTypeName", `${manifest.label} Document`),
          entry("CFBundleTypeRole", "Editor"),
          entry("LSHandlerRank", "Alternate"),
          ...(extensions.length ? [list("CFBundleTypeExtensions", extensions)] : []),
          ...(mimes.length ? [list("CFBundleTypeMIMETypes", mimes)] : []),
        ].join("\n")}</dict></array>`
      : null;
  const lines = [
    entry("CFBundleDevelopmentRegion", "en"),
    entry("CFBundleExecutable", manifest.label),
    entry("CFBundleIconFile", "AppIcon"),
    entry("CFBundleIdentifier", `computer.yore.${manifest.id}`),
    entry("CFBundleInfoDictionaryVersion", "6.0"),
    entry("CFBundleName", manifest.label),
    entry("CFBundleDisplayName", manifest.label),
    entry("CFBundlePackageType", "APPL"),
    entry("CFBundleShortVersionString", version),
    entry("CFBundleVersion", version),
    entry("LSMinimumSystemVersion", "14.0"),
    "<key>NSHighResolutionCapable</key><true/>",
    "<key>NSSupportsAutomaticGraphicsSwitching</key><true/>",
    entry(
      "NSCameraUsageDescription",
      `${manifest.label} uses your camera when you take a picture or record video.`,
    ),
    entry(
      "NSMicrophoneUsageDescription",
      `${manifest.label} uses your microphone when you record sound.`,
    ),
    ...(documents ? [documents] : []),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${lines.join("\n")}
</dict></plist>
`;
}
