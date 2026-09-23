// CommonDialog — the system's Open, Save As, Color and Font dialogs for a
// running form (VB6's CommonDialog control). A component: a tile at design
// time, nothing on the running form. Each `show…` method is a sheet on the
// run window over the desktop's own picker (the file picker, ColorPicker, the
// font families Properties offers); it writes what the user chose back into
// the component's properties and also returns it, or null on Cancel.

import { COMPONENT_PROPS, COMPONENT_SIZE, componentInstance } from "./component.ts";
import { type ControlType } from "./types.ts";

export const commonDialog: ControlType = {
  type: "commondialog",
  label: "CommonDialog",
  icon: "folder",
  namePrefix: "CommonDialog",
  defaultSize: COMPONENT_SIZE,
  minSize: COMPONENT_SIZE,
  props: [
    ...COMPONENT_PROPS,
    {
      key: "dialogTitle",
      label: "DialogTitle",
      kind: "text",
      description: "The dialog's title. Empty uses Open, Save As, Color or Font.",
    },
    {
      key: "fileName",
      label: "FileName",
      kind: "text",
      description:
        "The path showOpen or showSave returned, and the name showSave suggests. Code may set it first.",
    },
    {
      key: "initDir",
      label: "InitDir",
      kind: "text",
      description: "The folder the file dialogs open in. Empty uses /Home/Documents.",
    },
    {
      key: "filter",
      label: "Filter",
      kind: "text",
      description:
        "Which kinds of file showOpen offers, comma-separated (image, music, movie, note, file, wrench…). Empty offers every file.",
    },
    {
      key: "color",
      label: "Color",
      kind: "color",
      theme: false,
      description: "The colour showColor starts on and returns.",
    },
    {
      key: "font",
      label: "Font",
      kind: "font",
      description: "The font showFont starts on and returns (as fontName, fontSize, fontBold…).",
    },
  ],
  events: [],
  methods: [
    {
      name: "showOpen",
      params: [],
      description: "Asks for a file to open. Returns its path (also FileName), or null.",
    },
    {
      name: "showSave",
      params: [],
      description: "Asks where to save. Returns the path (also FileName), or null.",
    },
    {
      name: "showColor",
      params: [],
      description: 'Asks for a colour. Returns it as "#rrggbb" (also Color), or null.',
    },
    {
      name: "showFont",
      params: [],
      description:
        "Asks for a font. Sets fontName, fontSize, fontBold, fontItalic and fontUnderline; returns true, or null.",
    },
  ],
  visual: false,
  defaultProps: () => ({
    tag: "",
    group: "",
    dialogTitle: "",
    fileName: "",
    initDir: "",
    filter: "",
    color: "#000000",
    fontName: "",
    fontSize: 14,
    fontBold: false,
    fontItalic: false,
    fontUnderline: false,
  }),
  build: (_mode, props) => componentInstance("folder", props),
};
