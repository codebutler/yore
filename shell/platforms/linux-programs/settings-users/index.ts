// Users: lifecycle only; the panel is view.ts.
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { panelApp } from "../panel-parts.ts";
import { buildUsersView } from "./view.ts";

export const create = (context: AppFactoryContext) =>
  panelApp(context, { app: "settings-users", title: "Users" }, buildUsersView);
