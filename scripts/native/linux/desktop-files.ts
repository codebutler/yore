// What the Linux desktop is told about a packaged app: its `.desktop` file
// and the content types of the documents only Yore apps open.
import type { AppManifest } from "../../../sdk/system/apps.ts";
import {
  desktopEntryText,
  menuCategories,
} from "../../../sdk/platform/native/linux/desktop-entry.ts";
import {
  claimedSchemes,
  openedExtensions,
  type PlistManifest,
} from "../scriptc/standalone/info-plist.ts";

/** What the files say of an app: a manifest's own fields. */
export type LinuxManifest = PlistManifest &
  Pick<AppManifest, "category" | "description" | "keywords" | "startMenu" | "help" | "packages"> & {
    readonly icon: string;
    /** Where the project of a Wrench app is, once installed. */
    readonly project?: string;
    /** Where what a script may ask of it is written, once installed. */
    readonly dictionary?: string;
  };

/** The reverse-DNS name of app `id`: its `.desktop` file's, its icon's, its
 *  D-Bus name's and its windows' `app_id`. */
export const applicationName = (id: string): string => `computer.yore.${id}`;

/** The type the system's shared MIME database gives each extension. */
export type SystemTypes = ReadonlyMap<string, string>;

/** Reads `globs2` (`weight:type:glob[:flags]`): plain `*.ext` patterns, the
 *  heaviest first as the file lists them. */
export function parseGlobs(globs2: string): SystemTypes {
  const types = new Map<string, string>();
  for (const line of globs2.split("\n")) {
    const match = /^\d+:([^:]+):\*\.([^*?[\]:]+)(?::|$)/.exec(line);
    const extension = match?.[2]?.toLowerCase();
    if (match?.[1] && extension && !types.has(extension)) types.set(extension, match[1]);
  }
  return types;
}

/** What the record kinds that name no extension hold. */
const KIND_TYPES: Readonly<Record<string, readonly string[]>> = {
  note: ["text/plain"],
  image: ["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp", "image/svg+xml"],
  music: ["audio/mpeg", "audio/ogg", "audio/flac", "audio/x-wav", "audio/mp4", "audio/midi"],
  movie: ["video/mp4", "video/webm", "video/x-matroska", "video/quicktime"],
  folder: ["inode/directory"],
};

const own = (extension: string) => `application/x-yore-${extension.replace(/[^a-z0-9.+-]/g, "-")}`;

/** The type of files ending in `.extension`: one the system does not know is
 *  Yore's own, defined by {@link mimePackage}. */
export function extensionType(extension: string, system: SystemTypes): string {
  return system.get(extension) ?? own(extension);
}

/** Every type the app opens, its URL schemes' handlers included. */
export function openedTypes(manifest: LinuxManifest, system: SystemTypes): string[] {
  const kinds = [
    ...(manifest.opens ?? []),
    ...(manifest.secondaryOpens ?? []).filter((each) => typeof each === "string"),
  ];
  return [
    ...new Set([
      ...openedExtensions(manifest).map((extension) => extensionType(extension, system)),
      ...(manifest.openMimes ?? []),
      ...kinds.flatMap((kind) => KIND_TYPES[kind] ?? []),
      ...claimedSchemes(manifest).map((scheme) => `x-scheme-handler/${scheme}`),
    ]),
  ];
}

/** The `.desktop` file of a wallpaper or a screen saver, which is
 *  `yore-wallpaper` told which to run. No menu shows it; the desktop's own
 *  list of them does. */
export function visualDesktopFile(id: string, visual: AppManifest): string {
  return desktopEntryText({
    name: visual.label,
    exec: ["yore-wallpaper", `--run=${id}`],
    icon: applicationName("wallpaper"),
    noDisplay: true,
    categories: menuCategories("system"),
    keywords: [],
    mimeTypes: [],
    startupWmClass: applicationName(id),
    extra: { "X-Yore-Icon": visual.icon ?? "px-image", "X-Yore-Kind": visual.kind },
  });
}

/** The app's `.desktop` file. Its glyph and Start menu category ride along
 *  (`X-Yore-…`): Yore's own shell draws the pixel glyph rather than the tile
 *  other desktops show. */
export function appDesktopFile(manifest: LinuxManifest, system: SystemTypes): string {
  const name = applicationName(manifest.id);
  const category = manifest.category ?? "accessories";
  return desktopEntryText({
    name: manifest.label,
    ...(manifest.description ? { comment: manifest.description } : {}),
    exec: [`yore-${manifest.id}`, "%U"],
    icon: name,
    ...(manifest.startMenu === false || category === "service" ? { noDisplay: true } : {}),
    categories: menuCategories(category),
    keywords: manifest.keywords ?? [],
    mimeTypes: openedTypes(manifest, system),
    startupWmClass: name,
    extra: {
      "X-Yore-Icon": manifest.icon,
      "X-Yore-Category": category,
      ...(manifest.help ? { "X-Yore-Help": manifest.help } : {}),
      ...(manifest.project ? { "X-Yore-Project": manifest.project } : {}),
      ...(manifest.dictionary ? { "X-Yore-Dictionary": manifest.dictionary } : {}),
      ...(manifest.packages?.length
        ? {
            "X-Yore-Packages": manifest.packages
              .map((each) => (typeof each === "string" ? each : each.id))
              .join(","),
          }
        : {}),
    },
  });
}

/** The shared-mime-info package defining the documents only Yore opens. */
export function mimePackage(manifests: readonly LinuxManifest[], system: SystemTypes): string {
  const extensions = [...new Set(manifests.flatMap(openedExtensions))]
    .filter((extension) => !system.has(extension))
    .filter((extension) => /^[a-z0-9.+-]+$/.test(extension))
    .sort();
  const types = extensions.map(
    (extension) =>
      `  <mime-type type="${own(extension)}">\n` +
      `    <comment>Yore ${extension} document</comment>\n` +
      // Below shared-mime-info's own 50, so a type it knows wins.
      `    <glob pattern="*.${extension}" weight="40"/>\n` +
      `  </mime-type>\n`,
  );
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">\n' +
    types.join("") +
    "</mime-info>\n"
  );
}
