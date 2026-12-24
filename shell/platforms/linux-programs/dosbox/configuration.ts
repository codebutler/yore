// What DOSBox is told of a game: a settings file of its own, whose last part
// (`[autoexec]`) starts the program.
import type { PropertySection } from "../../../../sdk/gui/toolkit.ts";
import type { ShelfValue } from "../shelf/items.ts";

type Values = Readonly<Record<string, ShelfValue>>;

const enumerated = (options: Readonly<Record<string, string>>) =>
  Object.entries(options).map(([value, label]) => ({ value, label }));

/** What a setting is until it is changed. */
export const DEFAULTS: Values = {
  fullscreen: false,
  size: "2",
  scaler: "normal2x",
  aspect: true,
  cycles: "auto",
  machine: "svga_s3",
  memory: "16",
  sound: "sb16",
  arguments: "",
  joystick: "auto",
};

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
        key: "size",
        label: "Size",
        kind: "enum",
        options: enumerated({ "1": "As drawn", "2": "Double", "3": "Triple" }),
        description: "How large the window is beside what the game draws.",
      },
      {
        key: "scaler",
        label: "Smoothing",
        kind: "enum",
        options: enumerated({
          normal2x: "None",
          advmame2x: "AdvMAME",
          hq2x: "HQ",
          "2xsai": "2xSaI",
          tv2x: "Television",
          scan2x: "Scan lines",
          rgb2x: "Shadow mask",
        }),
      },
      {
        key: "aspect",
        label: "Old proportions",
        kind: "boolean",
        description: "320×200 filled a 4:3 screen: pictures were taller than they are drawn.",
      },
    ],
  },
  {
    id: "computer",
    label: "Computer",
    specs: [
      {
        key: "cycles",
        label: "Speed",
        kind: "enum",
        options: enumerated({
          auto: "By itself",
          "fixed 300": "XT, 4.77 MHz",
          "fixed 3000": "286, 12 MHz",
          "fixed 7800": "386, 33 MHz",
          "fixed 26800": "486, 66 MHz",
          "fixed 77000": "Pentium, 100 MHz",
          max: "As fast as it can",
        }),
        description: "A game that runs too fast wants an older computer.",
      },
      {
        key: "machine",
        label: "Graphics",
        kind: "enum",
        options: enumerated({
          svga_s3: "Super VGA",
          vgaonly: "VGA",
          ega: "EGA",
          cga: "CGA",
          tandy: "Tandy",
          pcjr: "PCjr",
          hercules: "Hercules",
        }),
      },
      {
        key: "memory",
        label: "Memory",
        kind: "enum",
        options: enumerated({
          "1": "1 MB",
          "4": "4 MB",
          "16": "16 MB",
          "32": "32 MB",
          "63": "63 MB",
        }),
      },
      {
        key: "sound",
        label: "Sound card",
        kind: "enum",
        options: enumerated({
          sb16: "Sound Blaster 16",
          sbpro2: "Sound Blaster Pro",
          sb1: "Sound Blaster",
          none: "None",
        }),
        description: "Address 220, interrupt 7, DMA 1 and 5, as a game's setup asks.",
      },
      {
        key: "joystick",
        label: "Joystick",
        kind: "enum",
        options: enumerated({
          auto: "By itself",
          "2axis": "Two axes",
          "4axis": "Four axes",
          none: "None",
        }),
      },
    ],
  },
];

/** The row for what is said to the program as it starts. */
export const PROGRAM_SETTINGS: PropertySection = {
  id: "program",
  label: "Program",
  specs: [
    {
      key: "arguments",
      label: "Arguments",
      kind: "text",
      description: "What would be typed after its name.",
    },
  ],
};

const VALID = /^[!#$%&'()@^_`{}~\w-]{1,8}(?:\.[!#$%&'()@^_`{}~\w-]{1,3})?$/;

/** What DOS calls the file or folder `name`, whose folder holds `beside` too: a
 *  long name is cut to six letters and a number, as DOSBox does. */
export function dosName(name: string, beside: readonly string[] = []): string {
  if (VALID.test(name)) return name.toUpperCase();
  const short = (each: string) => {
    const bare = each
      .toUpperCase()
      .replace(/^\.+|\.+$/g, "")
      .replaceAll(" ", "");
    const dot = bare.indexOf(".");
    return {
      stem: (dot < 0 ? bare : bare.slice(0, dot)).slice(0, 6),
      ending: dot < 0 ? "" : bare.slice(bare.lastIndexOf(".") + 1).slice(0, 3),
    };
  };
  const { stem, ending } = short(name);
  // It numbers those that begin alike as it finds them, by name.
  const alike = [...new Set([...beside, name])]
    .filter((each) => !VALID.test(each) && short(each).stem === stem)
    .sort((a, b) => (a.toUpperCase() < b.toUpperCase() ? -1 : 1));
  return `${stem}~${String(alike.indexOf(name) + 1)}${ending ? `.${ending}` : ""}`;
}

/** A choice of a list, or what it is by itself: a value may come from a file
 *  somebody wrote. */
function chosen(values: Values, key: string): string {
  const spec = SETTINGS.flatMap(({ specs = [] }) => specs).find((each) => each.key === key);
  const value = values[key];
  const isOne =
    spec?.kind === "enum" && spec.options.some((option) => option.value === String(value));
  return String(isOne ? value : DEFAULTS[key]);
}

export interface DosStart {
  /** The folders on C: down to the program, and the program, by their DOS
   *  names. None: a prompt. */
  readonly program?: readonly string[];
  readonly values: Values;
}

/** Where DOSBox, in its sandbox, finds the folder that is its disk C:. */
export const DISK = "/disk";

/** The settings file of a start. A program gets C: and nothing more: no other
 *  folder can be made a disk of its (`-securemode`), and DOSBox sees no other. */
export function configuration({ program, values }: DosStart): string {
  const isPlain = chosen(values, "scaler") === "normal2x";
  const size = chosen(values, "size");
  const scaler = isPlain
    ? { "1": "none", "2": "normal2x", "3": "normal3x" }[size]
    : chosen(values, "scaler");
  const said = String(values["arguments"] ?? "")
    .replace(/[\r\n]+/g, " ")
    .trim();
  const folders = program?.slice(0, -1) ?? [];
  const name = program?.at(-1);
  return [
    "[sdl]",
    `fullscreen=${String(values["fullscreen"] === true)}`,
    // The library below DOSBox fits the picture to the screen. With `desktop`
    // DOSBox places it itself, in a surface smaller than it takes it for, and
    // writes past its end.
    "fullresolution=original",
    "output=surface",
    "autolock=true",
    "[dosbox]",
    `machine=${chosen(values, "machine")}`,
    `memsize=${chosen(values, "memory")}`,
    "[render]",
    `aspect=${String((values["aspect"] ?? DEFAULTS["aspect"]) === true)}`,
    `scaler=${scaler ?? "normal2x"}${isPlain ? "" : " forced"}`,
    "[cpu]",
    "core=auto",
    `cycles=${chosen(values, "cycles")}`,
    "[sblaster]",
    `sbtype=${chosen(values, "sound")}`,
    "[joystick]",
    `joysticktype=${chosen(values, "joystick")}`,
    "[ipx]",
    "ipx=false",
    "[autoexec]",
    "@echo off",
    `mount c ${DISK}`,
    "config -securemode",
    "c:",
    ...folders.map((folder) => `cd ${folder}`),
    ...(name
      ? [`${name.endsWith(".BAT") ? "call " : ""}${name}${said ? ` ${said}` : ""}`, "exit"]
      : ["cls"]),
    "",
  ].join("\n");
}
