// A packaged app's Info.plist, from its manifest: its bundle id, name and
// version, the files it opens as CFBundleDocumentTypes and the URL schemes
// it claims as CFBundleURLTypes. A Yore app never
// claims to be the system's default for a type: every type it lists is an
// Alternate handler, so it shows under Open With and changes nobody's
// default.
import type { AppManifest } from "../../../../sdk/system/apps.ts";

/** What the plist reads of a manifest (a whole AppManifest is one). */
export type PlistManifest = Pick<
  AppManifest,
  "label" | "opens" | "openExts" | "openMimes" | "secondaryOpens" | "scheme" | "schemes"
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

/** The Mac's content type for what a record kind holds (user-fs.ts's
 *  payloads): a note is plain text, an image a picture, music any sound
 *  (MIDI included), a movie any video. A folder, an alias and a plain file
 *  name no kind of content, so an app opening them claims nothing. */
const KIND_CONTENT_TYPES: Readonly<Record<string, string>> = {
  note: "public.plain-text",
  image: "public.image",
  music: "public.audio",
  movie: "public.movie",
};

/** URL schemes the Mac keeps for itself: a file reaches an app as a
 *  document, never as a `file:` URL. */
const RESERVED_SCHEMES: ReadonlySet<string> = new Set(["file"]);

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

/** The content types `manifest`'s record kinds hold, once each, in
 *  manifest order. */
export function openedContentTypes(manifest: PlistManifest): string[] {
  const out = new Set<string>();
  const code = (value: string) => {
    const type = KIND_CONTENT_TYPES[value];
    if (type) out.add(type);
  };
  for (const value of manifest.opens ?? []) code(value);
  for (const matcher of manifest.secondaryOpens ?? [])
    if (typeof matcher === "string") code(matcher);
  return [...out];
}

/** The URL schemes the app claims: its id (every app claims its own,
 *  sdk/system/urls.ts), then those its manifest declares, lowercased, once
 *  each. */
export function claimedSchemes(manifest: PlistManifest): string[] {
  const out = new Set<string>();
  for (const scheme of [manifest.id, manifest.scheme ?? [], manifest.schemes ?? []].flat()) {
    const normal = scheme.toLowerCase();
    if (/^[a-z][a-z0-9+.-]*$/.test(normal) && !RESERVED_SCHEMES.has(normal)) out.add(normal);
  }
  return [...out];
}

/** The app's Info.plist (XML): bundle id `computer.yore.<id>`, its label as
 *  its name, `version`, the camera and microphone usage descriptions every
 *  Yore app carries, and one Alternate document type for what it opens. */
export function infoPlist(
  manifest: PlistManifest,
  version: string,
  extra: Readonly<Record<string, string>> = {},
): string {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(manifest.id)) throw new Error("Invalid app ID: " + manifest.id);
  const extensions = openedExtensions(manifest);
  const mimes = [...new Set(manifest.openMimes ?? [])];
  const contentTypes = openedContentTypes(manifest);
  const documentType = (name: string, rows: string[]) =>
    `<dict>${[
      entry("CFBundleTypeName", name),
      entry("CFBundleTypeRole", "Editor"),
      entry("LSHandlerRank", "Alternate"),
      ...rows,
    ].join("\n")}</dict>`;
  // macOS ignores a document type's extensions and MIME types when it names
  // content types too, so those are a document type of their own.
  const documentTypes = [
    ...(extensions.length || mimes.length
      ? [
          documentType(`${manifest.label} Document`, [
            ...(extensions.length ? [list("CFBundleTypeExtensions", extensions)] : []),
            ...(mimes.length ? [list("CFBundleTypeMIMETypes", mimes)] : []),
          ]),
        ]
      : []),
    ...(contentTypes.length
      ? [documentType(`${manifest.label} Content`, [list("LSItemContentTypes", contentTypes)])]
      : []),
  ];
  const documents = documentTypes.length
    ? `<key>CFBundleDocumentTypes</key><array>${documentTypes.join("")}</array>`
    : null;
  const urls = `<key>CFBundleURLTypes</key><array><dict>${[
    entry("CFBundleURLName", `computer.yore.${manifest.id}`),
    entry("CFBundleTypeRole", "Viewer"),
    list("CFBundleURLSchemes", claimedSchemes(manifest)),
  ].join("\n")}</dict></array>`;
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
    urls,
    ...Object.entries(extra).map(([key, value]) => entry(key, value)),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
${lines.join("\n")}
</dict></plist>
`;
}
