// Mouse & Touchpad settings: lifecycle only; the panel is view.ts.
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { panelApp } from "../panel-parts.ts";
import { buildMouseView } from "./view.ts";

export const create = (context: AppFactoryContext) =>
  panelApp(context, { app: "settings-mouse", title: "Mouse & Touchpad" }, buildMouseView);
