// Time zones and moments, as the Date & Time panel writes them.

/** A zone's place and where that is: `America/Argentina/Buenos_Aires` is
 *  Buenos Aires in Argentina, America. */
export function zonePlace(zone: string): { readonly place: string; readonly region: string } {
  const parts = zone.replaceAll("_", " ").split("/");
  return { place: parts.pop() ?? "", region: parts.reverse().join(", ") };
}

/** How far the zone is from Greenwich at `at`: `UTC+5:30`. */
export function zoneOffset(zone: string, at: number): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      timeZoneName: "shortOffset",
    }).formatToParts(at);
    return (parts.find(({ type }) => type === "timeZoneName")?.value ?? "").replace("GMT", "UTC");
  } catch {
    // One that this program's own tables do not have.
    return "";
  }
}

const two = (value: number) => String(value).padStart(2, "0");

/** A moment as the date and time fields hold it. */
export const fieldsOf = (at: Date): { readonly date: string; readonly time: string } => ({
  date: `${String(at.getFullYear()).padStart(4, "0")}-${two(at.getMonth() + 1)}-${two(at.getDate())}`,
  time: `${two(at.getHours())}:${two(at.getMinutes())}`,
});

/** What the fields say; null while they say no moment. */
export function momentOf(date: string, time: string): Date | null {
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !/^\d\d:\d\d(?::\d\d)?$/.test(time)) return null;
  const at = new Date(`${date}T${time}`);
  // The 31st of a month that has 30 days is the next one's first to it.
  return Number.isNaN(at.getTime()) || fieldsOf(at).date !== date ? null : at;
}
