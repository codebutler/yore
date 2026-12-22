/** Where joining a share link left the calendar: in the folder Calendar made, in another of Calendar's folders, or outside Calendar. */
export function joinLocation(target: string, actual: string, calendarRoot: string) {
  if (!actual.startsWith(calendarRoot + "/")) return "already-elsewhere" as const;
  return actual === target ? ("added" as const) : ("already-here" as const);
}
