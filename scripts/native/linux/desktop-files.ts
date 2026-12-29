// What the Linux desktop is told about a packaged app: its `.desktop` file
// and the content types of the documents only Yore apps open.
import type { AppCreateSpec, AppManifest } from "../../../sdk/system/apps.ts";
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
    /** Where its {@link appDeclarations} are, once installed. */
    readonly dictionary?: string;
    /** `AppManifest.linux.insteadOf`. */
    readonly insteadOf?: Readonly<Record<string, readonly string[]>>;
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
  image: ["image/png", "image/jpeg", "image/gif", "image/webp", "image/bmp"],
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

/** The name a new document gets when the app gives it none a file can say its
 *  type by: Yore's own files carry theirs in their records. */
function newFileName(spec: AppCreateSpec): string {
  const name = spec.defaultName ?? spec.label;
  if (spec.type === "folder" || /\.[a-z0-9]+$/i.test(name)) return name;
  const extension = { note: "txt", image: "png" }[spec.type ?? ""] ?? spec.type;
  return extension ? `${name}.${extension}` : name;
}

/** What the programs of the desktop are told of an app beyond its `.desktop`
 *  file (shell/platforms/linux-desktop/declared.ts): what a script may ask of
 *  it, the documents it makes and what it does with a file. Null when it says
 *  nothing. */
export function appDeclarations(
  manifest: Pick<AppManifest, "verbs" | "events" | "scriptClass" | "creates" | "fileActions">,
): Record<string, unknown> | null {
  const { verbs, events, scriptClass, creates, fileActions } = manifest;
  const said = {
    ...(verbs ? { verbs } : {}),
    ...(events ? { events } : {}),
    ...(scriptClass && (verbs || events) ? { scriptClass } : {}),
    ...(creates?.length
      ? {
          creates: creates.map((spec) => {
            // Which app opens it, the system says.
            const { creator: _, ...record } = spec.defaultRecord ?? { type: spec.type };
            return {
              label: spec.label,
              type: spec.type,
              defaultName: newFileName(spec),
              // One it makes in its own way it has to be asked for.
              ...(spec.create ? { byApp: true } : { defaultRecord: record }),
            };
          }),
        }
      : {}),
    ...(fileActions?.length ? { fileActions } : {}),
  };
  return Object.keys(said).length ? said : null;
}

type Opens = LinuxManifest["secondaryOpens"];

const kindTypes = (opens: Opens) =>
  (opens ?? []).flatMap((kind) => (typeof kind === "string" ? (KIND_TYPES[kind] ?? []) : []));

/** The types of the documents that are the app's, and its URL schemes'
 *  handlers. */
export function openedTypes(manifest: LinuxManifest, system: SystemTypes): string[] {
  return [
    ...new Set([
      ...openedExtensions({ ...manifest, secondaryOpens: [] }).map((extension) =>
        extensionType(extension, system),
      ),
      ...(manifest.openMimes ?? []),
      ...kindTypes(manifest.opens),
      ...claimedSchemes(manifest).map((scheme) => `x-scheme-handler/${scheme}`),
    ]),
  ];
}

/** Those it can open as well, when it is asked to (`secondaryOpens`). The
 *  system has no word for that: a program that names a type is as good as any
 *  other that does, and may be the one a text file opens in. */
export function alsoOpenedTypes(manifest: LinuxManifest, system: SystemTypes): string[] {
  const own = new Set(openedTypes(manifest, system));
  return [
    ...new Set([
      ...openedExtensions(manifest).map((extension) => extensionType(extension, system)),
      ...kindTypes(manifest.secondaryOpens),
    ]),
  ].filter((type) => !own.has(type));
}

/** `yore-mimeapps.list`: which of the apps that name a type opens it in a
 *  session of Yore's, as long as the user has said nothing; the system would
 *  take the first by name. As on the desktop (file-opener.ts), a content type
 *  outranks an extension, and both a record kind; of two apps, the one listed
 *  first has it. A program that an app stands in for is offered no more. */
export function defaultApps(manifests: readonly LinuxManifest[], system: SystemTypes): string {
  const apps = new Map<string, string>();
  const named: readonly ((manifest: LinuxManifest) => readonly string[])[] = [
    ({ openMimes }) => openMimes ?? [],
    (manifest) => openedTypes({ ...manifest, opens: [] }, system),
    ({ opens }) => kindTypes(opens),
  ];
  for (const types of named)
    for (const manifest of manifests)
      for (const type of types(manifest))
        if (!apps.has(type)) apps.set(type, applicationName(manifest.id));
  const hidden = new Map<string, string[]>();
  for (const { insteadOf } of manifests)
    for (const [name, types] of Object.entries(insteadOf ?? {}))
      for (const type of types) hidden.set(type, [...(hidden.get(type) ?? []), name]);
  const group = (title: string, entries: Iterable<readonly [string, string]>) =>
    `[${title}]\n${[...entries]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([type, names]) => `${type}=${names}\n`)
      .join("")}`;
  return (
    group(
      "Default Applications",
      [...apps].map(([type, name]) => [type, `${name}.desktop`]),
    ) +
    group(
      "Removed Associations",
      [...hidden].map(([type, names]) => [type, names.map((name) => `${name}.desktop;`).join("")]),
    )
  );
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
  const also = alsoOpenedTypes(manifest, system);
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
      ...(also.length ? { "X-Yore-MimeType": also.join(",") } : {}),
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
