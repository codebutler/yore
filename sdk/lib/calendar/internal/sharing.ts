import { uniqueName } from "../../../system/files.ts";
import { joinShare } from "../../../system/sync.ts";
import { sharesAreKept } from "../../../system/sync/internal/keeping.ts";
import { isFolderTaken } from "../../../system/sync/internal/placing.ts";
import { traceCalendar } from "./debug.ts";
import { calendarRoot } from "./calendars.ts";
import { parseShareLink } from "./calendar-share.ts";
import { joinLocation } from "./calendar-flows.ts";

export type JoinCalendarResult = "added" | "already-here" | "already-elsewhere";

/** What a share link offers: the calendar's name, or why it is not a link. */
export function offerShareLink(raw: string): { name: string; problem: string } {
  const link = parseShareLink(raw);
  return link
    ? { name: link.name, problem: "" }
    : { name: "", problem: "That is not a calendar share link." };
}

/** Joins the calendar a share link names, into Calendar's folder. */
export async function joinCalendarLink(raw: string): Promise<JoinCalendarResult> {
  const link = parseShareLink(raw);
  if (!link) throw new Error("That is not a calendar share link.");
  const basename = await uniqueName(calendarRoot(), link.name);
  const target = `${calendarRoot()}/${basename}`;
  const share = await joinShare(link.syncUrl, { localRoot: target }).catch((error: unknown) => {
    // The name is a new one, so what is in the way is around it (placing.ts).
    if (isFolderTaken(error))
      throw new Error(
        "Calendar's own folder is shared, so somebody else's calendar cannot go in it. Stop sharing that folder first: Settings ▸ Sync ▸ Leave.",
        { cause: error },
      );
    throw error;
  });
  const location = joinLocation(target, share.localRoot, calendarRoot());
  traceCalendar("share joined", share.localRoot, location);
  return location;
}

/** What to say of a calendar whose link was joined. Whether it goes on
 *  following the others is the platform's to say. */
export function joinedText(result: JoinCalendarResult): string {
  if (result === "already-elsewhere")
    return "Already synced outside Calendar. Move its folder into Calendar to see it.";
  const done = result === "added" ? "Calendar added." : "Calendar already joined.";
  return sharesAreKept()
    ? done
    : `${done} Changes made by others do not arrive on this computer yet.`;
}
