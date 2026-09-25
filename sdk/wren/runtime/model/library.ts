// Program, Screen, Color and Align — the Wrench library classes that are not
// the stdlib's, as binding descriptors. Pure. Program and Screen are the
// running program and the desktop it runs on (runtime.ts answers them);
// Color and Align are values for colour and Alignment properties, answered
// in the VM.

import { constant, defineService, method, prop } from "../../bindings/define.ts";
import { t } from "../../bindings/types.ts";

export const Program = defineService("Program", {
  description:
    "The running program. (App is the scripting system's class for other apps, so Wrench's is Program.)",
  props: {
    title: prop(t.string, "The project's name (its file name without .wrench).", {
      readOnly: true,
    }),
    path: prop(t.string, "The folder the project is saved in.", { readOnly: true }),
  },
  methods: {
    end: method({}, t.void, "Ends the program at once, without Form_Unload (VB6's End)."),
    beep: method({}, t.void, "Plays the system beep."),
  },
});

export const Screen = defineService("Screen", {
  description: "The desktop the program runs on.",
  props: {
    width: prop(t.num, "The desktop's width, in pixels.", { readOnly: true }),
    height: prop(t.num, "The desktop's height, in pixels.", { readOnly: true }),
  },
});

const COLORS: readonly [string, string][] = [
  ["black", "#000000"],
  ["white", "#ffffff"],
  ["gray", "#808080"],
  ["silver", "#c0c0c0"],
  ["red", "#ff0000"],
  ["maroon", "#800000"],
  ["yellow", "#ffff00"],
  ["olive", "#808000"],
  ["green", "#00ff00"],
  ["teal", "#008080"],
  ["cyan", "#00ffff"],
  ["blue", "#0000ff"],
  ["navy", "#000080"],
  ["magenta", "#ff00ff"],
  ["purple", "#800080"],
  ["orange", "#ffa500"],
];

/** The desktop's theme colours: stored as the name, painted as whatever the
 *  user's accent and light/dark mode make it at the time. */
const THEME_COLORS: readonly [string, string][] = [
  ["accent", "The desktop's accent colour."],
  ["foreground", "The desktop's text colour."],
  ["background", "The desktop's background colour."],
  ["window", "The desktop's window colour."],
  ["button", "The desktop's button face colour."],
  ["input", "The desktop's text-field colour."],
  ["success", "The desktop's colour for success."],
  ["warning", "The desktop's colour for warnings."],
  ["danger", "The desktop's colour for errors."],
  ["share", "The desktop's colour for shared things."],
];

export const Color = defineService("Color", {
  description:
    "Colours for ForeColor, BackColor and friends: \"#rrggbb\", a theme colour such as Color.accent (it follows the desktop's accent and light/dark mode), or Color.adaptive(light, dark). Color.theme (null) is the control's own default.",
  constants: {
    ...Object.fromEntries(COLORS.map(([name, hex]) => [name, constant(hex, hex)])),
    ...Object.fromEntries(THEME_COLORS.map(([name, doc]) => [name, constant(name, doc)])),
    theme: constant(null, "Follow the desktop's theme colour."),
  },
  methods: {
    adaptive: method(
      { light: t.color, dark: t.color },
      t.color,
      'A colour that is light in light mode and dark in dark mode ("#336699/#88aadd").',
      { wren: 'return light + "/" + dark' },
    ),
    rgb: method(
      { red: t.num, green: t.num, blue: t.num },
      t.color,
      'A colour from three numbers 0–255, as "#rrggbb".',
      { wren: 'return "#" + hex_(red) + hex_(green) + hex_(blue)' },
    ),
  },
  wren: `
    static hex_(n) {
      var v = n.round
      if (v < 0) v = 0
      if (v > 255) v = 255
      var digits = "0123456789abcdef"
      return digits[(v / 16).floor] + digits[v % 16]
    }
  `,
});

export const Align = defineService("Align", {
  description: "Values for Alignment.",
  constants: {
    left: constant("left", "Left-justified."),
    right: constant("right", "Right-justified."),
    center: constant("center", "Centred."),
  },
});
