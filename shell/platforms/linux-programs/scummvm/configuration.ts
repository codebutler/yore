// ScummVM's own settings file, `scummvm.ini`: its games are its sections. The
// file stays ScummVM's: only what must change in it does.
import type { PropertySection } from "../../../../sdk/gui/toolkit.ts";
import type { ShelfItem, ShelfValue } from "../shelf/items.ts";

/** ScummVM's own section; the others are games. */
const OWN = "scummvm";
const SECTION = /^\[([^\]]+)\]\s*$/;

/** The games of the file `text`. */
export function gamesIn(text: string): ShelfItem[] {
  const games: { id: string; keys: Map<string, string> }[] = [];
  let keys: Map<string, string> | null = null;
  for (const line of text.split(/\r?\n/)) {
    const section = SECTION.exec(line)?.[1];
    if (section !== undefined) {
      keys = section === OWN ? null : new Map();
      if (keys) games.push({ id: section, keys });
      continue;
    }
    const at = line.indexOf("=");
    if (keys && at > 0 && !line.startsWith("#"))
      keys.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  return games.flatMap(({ id, keys: found }) => {
    const place = found.get("path");
    // A keymap or a cloud service has a section too, and is nowhere.
    if (!place || !(found.has("gameid") || found.has("engineid"))) return [];
    return [{ id, name: found.get("description") || id, place, menu: true, values: {} }];
  });
}

/** `text` without the game `id`. */
export function withoutGame(text: string, id: string): string {
  let inside = false;
  return text
    .split("\n")
    .filter((line) => {
      const section = SECTION.exec(line)?.[1];
      if (section !== undefined) inside = section === id;
      return !inside;
    })
    .join("\n");
}

/** Where the folders of the browser's ScummVM are here. */
export interface BrowserFolders {
  /** `/games`: the games that came with it. */
  readonly shipped: string;
  /** `/vfs`: the user's games. */
  readonly games: string;
}

/** `text` as ScummVM on this computer reads it: written by the browser's, it
 *  names folders that are only there. Any other is left as it is. */
export function fromBrowser(text: string, { shipped, games }: BrowserFolders): string {
  return text
    .split("\n")
    .flatMap((line) => {
      const match = /^(\w+)=(\/(games|vfs|saves|data)(?:\/(.*))?)\s*$/.exec(line);
      if (!match) return [line];
      const [, key = "", , root = "", rest = ""] = match;
      // Its saves and its own files are where it is told, or knows.
      if (root === "saves" || root === "data") return [];
      return [`${key}=${root === "games" ? shipped : games}${rest ? `/${rest}` : ""}`];
    })
    .join("\n");
}

/** The first settings file: the games that came with Yore. */
export function firstSettings(
  shipped: string,
  games: readonly { readonly id: string; readonly label: string }[],
): string {
  return [
    `[${OWN}]`,
    ...games.flatMap(({ id, label }) => [
      "",
      `[${id}]`,
      `engineid=${id}`,
      `gameid=${id}`,
      `description=${label}`,
      `path=${shipped}/${id}`,
    ]),
    "",
  ].join("\n");
}

/** What a setting is until it is changed: ScummVM's own. */
export const DEFAULTS: Readonly<Record<string, ShelfValue>> = {
  fullscreen: false,
  "aspect-ratio": false,
  filtering: false,
  "scale-factor": "3",
  subtitles: false,
  "music-driver": "auto",
  "music-volume": 75,
  "sfx-volume": 75,
  "speech-volume": 75,
};

const enumerated = (options: Readonly<Record<string, string>>) =>
  Object.entries(options).map(([value, label]) => ({ value, label }));
const volume = (key: string, label: string) =>
  ({ key, label, kind: "number", min: 0, max: 100, step: 5 }) as const;

export const SETTINGS: readonly PropertySection[] = [
  {
    id: "picture",
    label: "Picture",
    specs: [
      {
        key: "fullscreen",
        label: "Full screen",
        kind: "boolean",
        description: "Alt+Enter changes it while the game runs.",
      },
      {
        key: "scale-factor",
        label: "Size",
        kind: "enum",
        options: enumerated({ "1": "As drawn", "2": "Double", "3": "Triple", "4": "Four times" }),
      },
      {
        key: "aspect-ratio",
        label: "Old proportions",
        kind: "boolean",
        description: "320×200 filled a 4:3 screen: pictures were taller than they are drawn.",
      },
      { key: "filtering", label: "Smooth edges", kind: "boolean" },
    ],
  },
  {
    id: "sound",
    label: "Sound",
    specs: [
      {
        key: "music-driver",
        label: "Music",
        kind: "enum",
        options: enumerated({
          auto: "By itself",
          adlib: "AdLib",
          mt32: "Roland MT-32",
          fluidsynth: "General MIDI",
          pcspk: "PC speaker",
          null: "None",
        }),
        description: "MT-32 needs the ROM files of one, in the game’s folder.",
      },
      volume("music-volume", "Music volume"),
      volume("sfx-volume", "Effects volume"),
      volume("speech-volume", "Speech volume"),
      { key: "subtitles", label: "Subtitles", kind: "boolean" },
    ],
  },
];

/** The options that say `values`: only what was changed here, so that what is
 *  chosen in ScummVM's own window counts for the rest. */
export function optionsOf(values: Readonly<Record<string, ShelfValue>>): string[] {
  return SETTINGS.flatMap(({ specs = [] }) => specs).flatMap((spec) => {
    const value = values[spec.key];
    if (value === undefined) return [];
    if (spec.kind === "boolean") return [`--${value === true ? "" : "no-"}${spec.key}`];
    if (spec.kind === "number") {
      const percent = Math.min(100, Math.max(0, Number(value) || 0));
      return [`--${spec.key}=${String(Math.round(percent * 2.55))}`];
    }
    return spec.kind === "enum" && spec.options.some((option) => option.value === value)
      ? [`--${spec.key}=${String(value)}`]
      : [];
  });
}
