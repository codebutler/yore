// Pure room-name normalization shared by Buzz's retained Join dialog and its
// networking coordinator. Keeping this leaf free of room/session imports lets
// the view construct and record headlessly.

export function slugifyRoomName(name: string): string {
  return name
    .toLowerCase()
    .replace(/^#+/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
