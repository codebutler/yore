import { alertDialog, confirmDialog } from "../../sdk/system/dialog.ts";
import { uniqueName } from "../../sdk/system/files.ts";
import { joinShare } from "../../sdk/system/sync.ts";
import { getAppValue } from "../../sdk/system/prefs.ts";
import { CALENDAR_ROOT } from "./calendars.ts";
import { parseShareLink } from "./calendar-share.ts";

export async function joinCalendarLink(raw: string, fromName = "Someone"): Promise<boolean> {
  const link = parseShareLink(raw);
  if (!link) return false;
  const agreed = await confirmDialog(
    `Add ${fromName}'s calendar “${link.name}”? Everyone with its share link can see and change its events. The link is the calendar's key.`,
    { title: "Add shared calendar", okLabel: "Add to Calendar" },
  );
  if (!agreed) return false;
  const basename = await uniqueName(CALENDAR_ROOT, link.name);
  const target = `${CALENDAR_ROOT}/${basename}`;
  const share = await joinShare(link.syncUrl, { localRoot: target });
  if (!share.localRoot.startsWith(CALENDAR_ROOT + "/")) {
    await alertDialog(
      `This calendar is already synced into ${share.localRoot}. Move that folder into Calendar to see it.`,
      { title: "Already joined" },
    );
    return true;
  }
  if (share.localRoot !== target) {
    await alertDialog(`This calendar is already joined in ${share.localRoot}.`, {
      title: "Already joined",
    });
  }
  if (getAppValue("calendar", "shareDebug") === "1")
    console.info("[calendar-share] joined", share.localRoot);
  return true;
}
