import { Box, Input, ListView, Menu, Text, Button } from "../../sdk/gui/toolkit.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import {
  alertDialog,
  colorDialog,
  confirmDialog,
  customDialog,
  messageDialog,
  promptDialog,
} from "../../sdk/system/dialog.ts";
import { copyText } from "../../sdk/system/clipboard.ts";
import { moveToTrash } from "../../sdk/system/files.ts";
import { send } from "../../sdk/system/mail.ts";
import { createShare, invite, leaveShare, shares, type SyncShare } from "../../sdk/system/sync.ts";
import { Color } from "../../sdk/std/color.ts";
import { traceCalendar } from "./debug.ts";
import { buildShareLink, SHARE_KIND, type SharePayload } from "./calendar-share.ts";
import { populateAttendeePicker, type PickerForm } from "./people-picker.ts";
import { applyLeaveChoice, pendingMenuItems, shareAfterConfirmation } from "./calendar-flows.ts";
import {
  createCalendar,
  listCalendars,
  setCalendarInfo,
  refreshSubscription,
  type CalendarFolder,
} from "./store.ts";
import { published, publishCalendar, stopPublishing } from "./publishing.ts";
import { reportCalendarAction } from "./publication-guards.ts";
import { propertyAt } from "../../sdk/std/record.ts";

// Promise rejection handlers forward the logger's opaque completion; keep
// runtime console member lookup, receiver and promise adoption unchanged.
declare const console: Omit<typeof globalThis.console, "error"> & {
  error(...args: unknown[]): unknown;
};

function runAction(action: () => Promise<unknown>): void {
  void reportCalendarAction(action, (message) =>
    alertDialog(`Calendar could not complete that action: ${message}`),
  );
}

async function confirmPublishedShare(folder: CalendarFolder): Promise<boolean> {
  if (!propertyAt(published(), folder.id) || (await findShare(folder))) return true;
  return confirmDialog(
    "This calendar is published to everyone on YoreNet who can see your shared folder. Sharing it now will also publish other people's events.",
    { title: "Share published calendar", okLabel: "Share Anyway" },
  );
}

function calendar(id: string): CalendarFolder | null {
  return listCalendars().find((item) => item.id === id) || null;
}

async function findShare(folder: CalendarFolder): Promise<SyncShare | null> {
  return (await shares()).find((share) => share.localRoot === folder.path) || null;
}

async function ensureShare(folder: CalendarFolder): Promise<SyncShare> {
  if (folder.id === "mine" || folder.pending || folder.subscription)
    throw new Error("Choose a ready calendar other than My Calendar.");
  return (await findShare(folder)) || createShare(folder.name, { localRoot: folder.path });
}

async function linkFor(folder: CalendarFolder): Promise<string> {
  const share = await ensureShare(folder);
  return buildShareLink(await invite(share.id), folder.name, folder.color);
}

export async function newCalendar(): Promise<void> {
  const name = await promptDialog("Name this calendar:", {
    title: "New Calendar",
    okLabel: "Create",
  });
  if (name) await createCalendar(name, "share");
}

export async function shareCalendar(id: string): Promise<void> {
  const folder = calendar(id);
  if (!folder || folder.id === "mine" || folder.pending || folder.subscription) {
    await alertDialog("Choose a calendar other than My Calendar to share.");
    return;
  }
  const selected = new Map<string, string>();
  const chosen = new Set<string>();
  const selection = new Text("Select people to receive a YorePost card.").size(12);
  const list = new ListView<string>()
    .noBorder()
    .empty("No known people yet. Paste a Mail address below.")
    .h(180);
  const picker: PickerForm = {
    attendeeList: list,
    pickerPeople: new Map(),
    pickerWired: false,
    pickerGeneration: 0,
  };
  const renderSelected = () => {
    selection.text(
      [...selected.values()].join(", ") || "Select people to receive a YorePost card.",
    );
    list.setHidden(false);
  };
  void populateAttendeePicker(picker, selected, chosen, renderSelected);
  const address = new Input().placeholder("Or paste a 64-digit Mail address").wFull();
  const body = new Box()
    .flexCol()
    .gap(8)
    .minW(340)
    .children([
      new Text(`Share “${folder.name}”`).weight(700),
      new Text(
        "Everyone with this link can read and change the calendar. The link is its key.",
      ).size(12),
      list,
      selection,
      address,
      new Button("Copy Invite Link").onClick(() => {
        runAction(() => copyInviteLink(folder.id));
      }),
    ]);
  const ok = await customDialog({
    title: "Share Calendar",
    body,
    okLabel: "Send YorePost",
    cancelLabel: "Cancel",
  }).result();
  picker.pickerGeneration++;
  if (ok !== true) return;
  for (const pubkey of selected.keys()) chosen.add(pubkey);
  const manual = address.getValue().trim().toLowerCase();
  if (manual) {
    if (!/^[a-f0-9]{64}$/.test(manual)) {
      await alertDialog("That Mail address must be 64 hexadecimal characters.");
      return;
    }
    chosen.add(manual);
  }
  if (!chosen.size) {
    await alertDialog("Select someone or enter a Mail address.");
    return;
  }
  if (!(await confirmPublishedShare(folder))) return;
  await shareAfterConfirmation(
    true,
    [...chosen],
    () => linkFor(folder),
    async (to, link) => {
      const payload: SharePayload = { v: 1, name: folder.name, color: folder.color, link };
      await send({
        to,
        subject: `${folder.name} shared calendar`,
        body: JSON.stringify(payload),
        kind: SHARE_KIND,
      });
    },
  );
  traceCalendar("share sent", { calendar: folder.name, recipients: chosen.size });
}

export async function copyInviteLink(id: string): Promise<void> {
  const folder = calendar(id);
  if (!folder) return;
  if (!(await confirmPublishedShare(folder))) return;
  await copyText(await linkFor(folder));
}

async function leaveCalendar(folder: CalendarFolder, share: SyncShare): Promise<void> {
  if (share.isOwner) {
    const stop = await confirmDialog(`Stop sharing ${folder.name}?`, {
      title: "Stop sharing calendar",
      okLabel: "Stop Sharing",
    });
    if (!stop) return;
    await stopPublishing(folder.id);
    await leaveShare(share.id);
    await alertDialog("Sharing stopped. The calendar stays on this desktop.");
    return;
  }
  const choice = await messageDialog(
    `Leave ${folder.name}? You can keep its folder here or move it to Trash.`,
    { title: "Leave shared calendar", buttons: ["Keep Local", "Move to Trash", "Cancel"] },
  );
  await applyLeaveChoice(
    choice,
    async () => {
      await stopPublishing(folder.id);
      await leaveShare(share.id);
    },
    () => moveToTrash(folder.path),
  );
}

export async function calendarMenu(
  id: string,
  x: number,
  y: number,
  changed?: () => void,
  /** How Refresh runs (Calendar's mounts the subscription's share first). */
  refresh: (id: string) => Promise<void> = refreshSubscription,
): Promise<void> {
  const folder = calendar(id);
  if (!folder) return;
  const share = folder.id === "mine" || folder.subscription ? null : await findShare(folder);
  if (folder.pending) {
    if (!share) return;
    const items = pendingMenuItems(true).map((label) =>
      new Menu(label).onClick(() => {
        if (label === "Leave…") runAction(() => leaveCalendar(folder, share));
        else
          runAction(async () =>
            copyText(buildShareLink(await invite(share.id), folder.name, folder.color)),
          );
      }),
    );
    openContextMenu(x, y, new Menu().replaceItems(items), desktopEnvironment());
    return;
  }
  openContextMenu(
    x,
    y,
    new Menu().replaceItems([
      ...(folder.subscription
        ? [
            new Menu("Refresh").onClick(
              () =>
                void refresh(id).catch((error: unknown) =>
                  console.error("[calendar] refresh failed:", error),
                ),
            ),
            new Menu("Unsubscribe…").onClick(() => {
              runAction(async () => {
                const yes = await confirmDialog(
                  `Unsubscribe from ${folder.name}? The cached calendar will move to Trash.`,
                  { title: "Unsubscribe", okLabel: "Unsubscribe" },
                );
                if (yes) {
                  await moveToTrash(folder.path);
                  changed?.();
                }
              });
            }),
          ]
        : [
            ...(folder.id === "mine"
              ? []
              : [
                  new Menu("Share…").onClick(() => {
                    runAction(() => shareCalendar(id));
                  }),
                  new Menu("Copy Invite Link").onClick(() => {
                    runAction(() => copyInviteLink(id));
                  }),
                ]),
            ...(propertyAt(published(), id)
              ? [
                  new Menu("Stop Publishing").onClick(() => {
                    runAction(async () => {
                      await stopPublishing(id);
                      changed?.();
                    });
                  }),
                ]
              : [
                  new Menu("Publish to Neighbors…").onClick(() => {
                    runAction(async () => {
                      await publishCalendar(folder);
                      changed?.();
                    });
                  }),
                ]),
          ]),
      ...(folder.id === "mine" || folder.subscription
        ? []
        : [
            new Menu("Color…").onClick(() => {
              runAction(async () => {
                const color = await colorDialog(Color.parse(folder.color));
                if (color) await setCalendarInfo(id, { color: color.toString() });
              });
            }),
            new Menu("Rename…").onClick(() => {
              runAction(async () => {
                const name = await promptDialog("Calendar name:", {
                  defaultValue: folder.name,
                  title: "Rename Calendar",
                });
                if (name) await setCalendarInfo(id, { name });
              });
            }),
          ]),
      ...(share
        ? [
            new Menu(share.isOwner ? "Stop Sharing" : "Leave…").onClick(() => {
              runAction(() => leaveCalendar(folder, share));
            }),
          ]
        : []),
    ]),
    desktopEnvironment(),
  );
}
