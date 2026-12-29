// Sound settings: lifecycle only; the panel is view.ts.
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { panelApp } from "../panel-parts.ts";
import { buildSoundView } from "./view.ts";

export const create = (context: AppFactoryContext) =>
  panelApp(context, { app: "settings-sound", title: "Sound" }, buildSoundView);
