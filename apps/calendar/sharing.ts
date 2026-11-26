import { alertDialog, confirmDialog } from "../../sdk/system/dialog.ts";
import { uniqueName } from "../../sdk/system/files.ts";
import { joinShare } from "../../sdk/system/sync.ts";
import { traceCalendar } from "./debug.ts";
import { calendarRoot } from "./calendars.ts";
import { parseShareLink } from "./calendar-share.ts";
import { joinLocation } from "./calendar-flows.ts";

export type JoinCalendarResult = "added" | "already-here" | "already-elsewhere" | "cancelled";

export async function joinCalendarLink(
  raw: string,
  fromName = "Someone",
): Promise<JoinCalendarResult> {
  const link = parseShareLink(raw);
  if (!link) return "cancelled";
  const agreed = await confirmDialog(
    `Add ${fromName}'s calendar “${link.name}”? Everyone with its share link can see and change its events. The link is the calendar's key.`,
    { title: "Add shared calendar", okLabel: "Add to Calendar" },
  );
  if (!agreed) return "cancelled";
  const basename = await uniqueName(calendarRoot(), link.name);
  const target = `${calendarRoot()}/${basename}`;
  const share = await joinShare(link.syncUrl, { localRoot: target });
  const location = joinLocation(target, share.localRoot, calendarRoot());
  if (location === "already-elsewhere") {
    await alertDialog(
      `This calendar is already synced into ${share.localRoot}. Move that folder into Calendar to see it.`,
      { title: "Already joined" },
    );
    return "already-elsewhere";
  }
  if (location === "already-here") {
    await alertDialog(`This calendar is already joined in ${share.localRoot}.`, {
      title: "Already joined",
    });
    return "already-here";
  }
  traceCalendar("share joined", share.localRoot);
  return location;
}
