export async function applyLeaveChoice(
  choice: string | null,
  leave: () => Promise<unknown>,
  trash: () => Promise<unknown>,
): Promise<void> {
  if (choice !== "Keep Local" && choice !== "Move to Trash") return;
  await leave();
  if (choice === "Move to Trash") await trash();
}

export async function shareAfterConfirmation(
  confirmed: boolean,
  recipients: readonly string[],
  linkForShare: () => Promise<string>,
  send: (recipient: string, link: string) => Promise<void>,
): Promise<void> {
  if (!confirmed || !recipients.length) return;
  const link = await linkForShare();
  for (const recipient of recipients) await send(recipient, link);
}

export function pendingMenuItems(hasShare: boolean): string[] {
  return hasShare ? ["Copy Invite Link", "Leave…"] : [];
}

export function joinLocation(target: string, actual: string, calendarRoot: string) {
  if (!actual.startsWith(calendarRoot + "/")) return "already-elsewhere" as const;
  return actual === target ? ("added" as const) : ("already-here" as const);
}
