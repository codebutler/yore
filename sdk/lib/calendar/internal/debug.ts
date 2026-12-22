import { storage } from "../../../system/prefs/app-state.ts";

export function traceCalendar(...parts: unknown[]): void {
  if (storage.get("yore.calendar.netDebug") === "1") console.debug("[calendar-net]", ...parts);
}
