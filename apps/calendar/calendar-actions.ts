import { Box, Input, ListView, Menu, Text, Button } from "../../sdk/gui/toolkit.ts";
import { desktopEnvironment } from "../../sdk/system/environment.ts";
import { openContextMenu } from "../../sdk/gui/menu.ts";
import {
  alertDialog,
  colorDialog,
  confirmDialog,
  customDialog,
  promptDialog,
} from "../../sdk/system/dialog.ts";
import { copyText } from "../../sdk/system/clipboard.ts";
import { moveToTrash } from "../../sdk/system/files.ts";
import { send } from "../../sdk/system/mail.ts";
import { createShare, invite, leaveShare, shares, type SyncShare } from "../../sdk/system/sync.ts";
import { Color } from "../../sdk/std/color.ts";
import { getAppValue } from "../../sdk/system/prefs.ts";
import { buildShareLink, SHARE_KIND, type SharePayload } from "./calendar-share.ts";
import { populateAttendeePicker, type PickerForm } from "./people-picker.ts";
import { createCalendar, listCalendars, setCalendarInfo, type CalendarFolder } from "./store.ts";

function calendar(id: string): CalendarFolder | null {
  return listCalendars().find((item) => item.id === id) || null;
}

async function findShare(folder: CalendarFolder): Promise<SyncShare | null> {
  return (await shares()).find((share) => share.localRoot === folder.path) || null;
}

async function ensureShare(folder: CalendarFolder): Promise<SyncShare> {
  if (folder.id === "mine" || folder.pending)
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
  if (!folder || folder.id === "mine" || folder.pending) {
    await alertDialog("Choose a calendar other than My Calendar to share.");
    return;
  }
  const link = await linkFor(folder);
  const selected = new Map<string, string>();
  const chosen = new Set<string>();
  const selection = new Text("Select people to receive a YorePost card.").size(12);
  const list = new ListView<string>()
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
      new Button("Copy Invite Link").onClick(() => void copyText(link)),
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
  const payload: SharePayload = { v: 1, name: folder.name, color: folder.color, link };
  for (const to of chosen)
    await send({
      to,
      subject: `${folder.name} shared calendar`,
      body: JSON.stringify(payload),
      kind: SHARE_KIND,
    });
  if (getAppValue("calendar", "shareDebug") === "1")
    console.info("[calendar-share] sent", { calendar: folder.name, recipients: chosen.size });
}

export async function copyInviteLink(id: string): Promise<void> {
  const folder = calendar(id);
  if (!folder) return;
  await copyText(await linkFor(folder));
}

async function leaveCalendar(folder: CalendarFolder, share: SyncShare): Promise<void> {
  await leaveShare(share.id);
  if (share.isOwner) {
    await alertDialog("Sharing stopped. The calendar stays on this desktop.");
    return;
  }
  const keep = await confirmDialog(
    `Keep ${folder.name} as a local calendar? Cancel moves its folder to Trash.`,
    { title: "Leave shared calendar", okLabel: "Keep", cancelLabel: "Move to Trash" },
  );
  if (!keep) await moveToTrash(folder.path);
}

export async function calendarMenu(id: string, x: number, y: number): Promise<void> {
  const folder = calendar(id);
  if (!folder || folder.id === "mine" || folder.pending) return;
  const share = await findShare(folder);
  openContextMenu(
    x,
    y,
    new Menu().replaceItems([
      new Menu("Share…").onClick(() => void shareCalendar(id)),
      new Menu("Copy Invite Link").onClick(() => void copyInviteLink(id)),
      new Menu("Color…").onClick(
        () =>
          void colorDialog(Color.parse(folder.color)).then(
            (color) => color && setCalendarInfo(id, { color: color.toString() }),
          ),
      ),
      new Menu("Rename…").onClick(
        () =>
          void promptDialog("Calendar name:", {
            defaultValue: folder.name,
            title: "Rename Calendar",
          }).then(async (name) => {
            if (name) await setCalendarInfo(id, { name });
          }),
      ),
      ...(share
        ? [
            new Menu(share.isOwner ? "Stop Sharing" : "Leave…").onClick(
              () => void leaveCalendar(folder, share),
            ),
          ]
        : []),
    ]),
    desktopEnvironment(),
  );
}
