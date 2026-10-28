/** Shared rich editing can mount its input before the first document presents. */
export function admitRichContextMenu(
  sharedOwned: boolean,
  presented: boolean,
  event: { preventDefault(): void },
): boolean {
  if (!sharedOwned || presented) return true;
  event.preventDefault();
  return false;
}
