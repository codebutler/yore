// Calc — canvas-rendered variant. Imports the SAME component factory
// as calc-pcui, but with the pc-ui-canvas backend. The Calc function
// itself doesn't change — different renderer, same component. This is
// the multi-backend proof of concept for the pc-ui architecture.

import * as ui from "../../lib/pc-ui-canvas/index.js";
import { defineCalc } from "../../lib/pc-ui-apps/calc.js";

export const { create } = defineCalc(ui, {
  id: "calc-pcui-canvas",
  title: "Calc (canvas)",
});
