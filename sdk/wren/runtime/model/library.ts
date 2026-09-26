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

export const Align = defineService("Align", {
  description: "Values for Alignment.",
  constants: {
    left: constant("left", "Left-justified."),
    right: constant("right", "Right-justified."),
    center: constant("center", "Centred."),
  },
});
