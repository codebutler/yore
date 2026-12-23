// Notification settings: lifecycle only; the panel is view.ts.
import type { AppFactoryContext } from "../../../../sdk/system/apps.ts";
import { panelApp } from "../panel-parts.ts";
import { buildNotificationsView } from "./view.ts";

export const create = (context: AppFactoryContext) =>
  panelApp(
    context,
    { app: "settings-notifications", title: "Notifications" },
    buildNotificationsView,
  );
