import {
  Badge,
  ListView,
  Text,
  accentColor as accent,
  foregroundColor as fg,
} from "../../sdk/gui/toolkit.ts";
import { buddies } from "../../sdk/system/presence.ts";

export interface CalendarPerson {
  pubkey: string;
  screenName: string;
  online: boolean;
  lastSeen: number;
}

export async function knownPeople(): Promise<CalendarPerson[]> {
  const people = new Map<string, CalendarPerson>();
  try {
    const { peers } = await import("../../sdk/system/mail.ts");
    for (const peer of peers()) people.set(peer.pubkey, { ...peer, online: false });
  } catch (error) {
    console.warn("[calendar] could not load peer roster:", error);
  }
  for (const buddy of buddies.get())
    people.set(buddy.pubkey, {
      pubkey: buddy.pubkey,
      screenName: buddy.screenName || people.get(buddy.pubkey)?.screenName || "",
      online: buddy.status !== "offline",
      lastSeen: buddy.ts,
    });
  return [...people.values()].sort(
    (a, b) =>
      Number(b.online) - Number(a.online) ||
      b.lastSeen - a.lastSeen ||
      a.pubkey.localeCompare(b.pubkey),
  );
}

export interface PickerForm {
  attendeeList: ListView<string>;
  pickerPeople: Map<string, { screenName: string }>;
  pickerWired: boolean;
  pickerGeneration: number;
}

export async function populateAttendeePicker(
  form: PickerForm,
  selected: Map<string, string>,
  newlyInvited: Set<string>,
  onChange: () => void,
): Promise<void> {
  const generation = ++form.pickerGeneration;
  const available = (await knownPeople()).filter((person) => !selected.has(person.pubkey));
  if (generation !== form.pickerGeneration) return;
  const byKey = new Map(available.map((person) => [person.pubkey, person]));
  form.pickerPeople = byKey;
  form.attendeeList
    .onRowNeeded(({ key, row }) => {
      if (typeof key !== "string") return;
      const person = byKey.get(key);
      if (!person) return;
      row.leading(new Badge().dot(7).background(person.online ? accent() : fg(0.3)));
      row.child(new Text(person.screenName || "(unnamed)").grow());
      row.trailing(new Text(person.pubkey.slice(0, 12) + "…").size(11).foreground(fg(0.5)));
    })
    .rows(
      available.map((person) => ({
        id: person.pubkey,
        label: person.screenName || person.pubkey,
        detail: person.online ? "online" : "offline",
      })),
    );
  if (!form.pickerWired)
    form.attendeeList.onChange((pubkey) => {
      if (typeof pubkey !== "string") return;
      const person = form.pickerPeople.get(pubkey);
      if (!person) return;
      selected.set(pubkey, person.screenName);
      newlyInvited.add(pubkey);
      form.attendeeList.setHidden(true);
      onChange();
      void populateAttendeePicker(form, selected, newlyInvited, onChange);
    });
  form.pickerWired = true;
}
