// Calc — DOM-rendered variant. The component itself lives in
// js/lib/pc-ui-apps/calc.js and runs unchanged on either pc-ui
// backend; this file just picks the DOM widget set.

import * as ui from "../../lib/pc-ui-dom/index.js";
import { defineCalc } from "../../lib/pc-ui-apps/calc.js";

export const { create } = defineCalc(ui, { id: "calc-pcui", title: "Calc (pc-ui)" });
