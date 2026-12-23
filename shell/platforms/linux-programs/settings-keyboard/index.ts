// Keyboard settings: lifecycle only; the panel is view.ts.
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { panelApp } from "../panel-parts.ts";
import { buildKeyboardView } from "./view.ts";

export const create = (context: AppFactoryContext) =>
  panelApp(context, { app: "settings-keyboard", title: "Keyboard" }, buildKeyboardView);
