// Calendar event editor form, built entirely from toolkit widgets.

import {
  Box,
  Button,
  Checkbox,
  Icon,
  Input,
  Select,
  TextArea,
  accentColor as accent,
  buttonColor as bgButton,
  foregroundColor as fg,
  hexColor as hex,
  windowColor as bgWindow,
  Radio,
  type Widget,
  Style,
  Text,
} from "../../sdk/gui/toolkit.ts";
import {
  parseDateInput,
  parseTimeInput,
  toDateInput,
  toTimeInput,
  startOfDay,
  addDays,
  WEEKDAY_CODES,
  WEEKDAY_SHORT,
} from "./util/date.ts";
import { CATEGORIES } from "./categories.ts";

interface RecurRule {
  freq: string;
  interval: number;
  byday?: string[];
  bymonthday?: number;
  until?: number;
  count?: number;
}

interface Attendee {
  pubkey: string;
  name?: string;
  rsvp?: string;
}

interface EventSeed {
  title?: string;
  location?: string;
  notes?: string;
  category?: string;
  allDay?: boolean;
  dtStart: number;
  dtEnd: number;
  recur?: RecurRule | null;
  exdates?: number[];
  overrides?: Record<string, unknown>;
  attendees?: Attendee[];
  organizer?: string;
  organizerName?: string;
}

type RecurrenceEnd = "never" | "on" | "after";

let recurrenceEndGroupSequence = 0;

interface FormWidgets {
  root: Box;
  title: Input;
  startDate: Input;
  startTime: Input;
  endDate: Input;
  endTime: Input;
  allDay: Checkbox;
  category: Select;
  categorySwatch: Box;
  location: Input;
  notes: TextArea;
  freq: Select;
  intervalWrap: Box;
  interval: Input;
  intervalUnit: Text;
  rowByday: Box;
  bydayBoxes: Checkbox[];
  rowRend: Box;
  rendValue(): RecurrenceEnd;
  setRend(value: RecurrenceEnd): void;
  until: Input;
  count: Input;
  attendeeChips: Box;
  attendeeList: Box;
  attendeePicker: Box;
}

export interface EditorDriver {
  root: Box;
  collect(): Record<string, unknown>;
  /** Newly-added (unsaved) attendees to send invites to on Save. */
  getInvites(): Array<{ pubkey: string; name: string }>;
  focusTitle(): void;
}

function formRow(label: string, control: Widget | Widget[], align: "center" | "start" = "center") {
  const row = new Box().flexRow().items(align).gap(8).size(14);
  row.child(new Text(label).flexNone().textAlign("right").w(70).foreground(fg(0.7)).size(13));
  for (const widget of Array.isArray(control) ? control : [control]) row.child(widget);
  return row;
}

function buildForm(): FormWidgets {
  const root = new Box()
    .flexCol()
    .gap(8)
    .p(10)
    .boxBorder()
    .background(bgWindow())
    .foreground(fg())
    .font("'VT323', monospace");

  const editorInput = (input: Input) =>
    input.h("auto").size(14).letterSpacing(0.03).foreground(fg(0.9)).padX(6);
  const title = editorInput(new Input().maxLen(120).placeholder("(no title)")).grow().minW(0);
  const startDate = editorInput(new Input().type("date")).flex("0 1 120px");
  const startTime = editorInput(new Input().type("time")).flex("0 1 90px").minW("auto");
  const endDate = editorInput(new Input().type("date")).flex("0 1 120px");
  const endTime = editorInput(new Input().type("time")).flex("0 1 90px").minW("auto");
  const when = new Box()
    .flexRow()
    .items("center")
    .flexWrap("wrap")
    .gap(4)
    .grow()
    .children([
      startDate,
      startTime,
      new Text("→").style("inline").foreground(fg(0.5)),
      endDate,
      endTime,
    ]);

  const allDay = new Checkbox("All-day").gap(4).size(13);
  const categorySwatch = new Box().w(10).h(10).rounded(2).flexNone();
  const category = new Select(CATEGORIES.map((item) => ({ value: item.key, label: item.label })))
    .subtleCaret()
    .popupStyle("context")
    .w(140)
    .padL(22)
    .flexRow()
    .items("center")
    .gap(6)
    .letterSpacing(0.05)
    .flexNone();
  const categoryControl = new Box()
    .relative()
    .w(140)
    .flexNone()
    .children([category, categorySwatch.absolute().left(7).top("50%").mT(-5).noPointer()]);
  const location = editorInput(new Input().maxLen(200)).grow().minW(0);

  const attendeeChips = new Box().flexRow().flexWrap("wrap").gap(4);
  const attendeeList = new Box()
    .flexCol()
    .mT(4)
    .border(accent(0.3))
    .background(bgWindow())
    .maxH(140)
    .scrollY()
    .setHidden(true);
  const attendeePicker = new Box().flexCol().child(
    new Button("+ Add invitee")
      .w("fit-content")
      .w(91.0625)
      .h(22)
      .padX(8)
      .padY(0)
      .size(13)
      .letterSpacing("inherit")
      .lineHeight("20px")
      .rounded(2)
      .background(bgButton())
      .foreground(fg())
      .onClick(() => {
        attendeeList.setHidden(!attendeeList.isHidden());
      }),
  );
  attendeePicker.child(attendeeList);
  const attendees = new Box()
    .flexCol()
    .gap(4)
    .grow()
    .minW(0)
    .children([attendeeChips, attendeePicker]);

  const freq = new Select([
    { value: "none", label: "Does not repeat" },
    { value: "WEEKLY", label: "Weekly" },
    { value: "MONTHLY", label: "Monthly" },
    { value: "YEARLY", label: "Yearly" },
  ])
    .subtleCaret()
    .popupStyle("context")
    .grow()
    .flexRow()
    .items("center")
    .gap(6)
    .letterSpacing(0.05);
  const interval = editorInput(
    new Input().type("number").numericBounds({ min: 1, max: 99 }).value("1"),
  )
    .w(50)
    .flexNone();
  const intervalUnit = new Text().style("inline");
  const intervalWrap = new Box()
    .flexRow()
    .items("center")
    .gap(4)
    .size(13)
    .children([new Text("every").style("inline"), interval, intervalUnit])
    .setHidden(true);
  const repeats = new Box()
    .flexRow()
    .items("center")
    .flexWrap("wrap")
    .gap(6)
    .grow()
    .children([freq, intervalWrap]);

  const bydayBoxes = WEEKDAY_SHORT.map((weekday) =>
    new Checkbox(weekday).gap(2).size(12).padX(4).padY(1).border(accent(0.3)).rounded(2),
  );
  const byday = new Box().flexRow().flexWrap("wrap").gap(4).children(bydayBoxes);
  const rowByday = formRow("On", byday).setHidden(true);

  let recurrenceEnd: RecurrenceEnd = "never";
  const recurrenceEndGroup = `calendar-recurrence-end-${++recurrenceEndGroupSequence}`;
  const never = new Radio(true).group(recurrenceEndGroup);
  const on = new Radio().group(recurrenceEndGroup);
  const after = new Radio().group(recurrenceEndGroup);
  const until = new Input().type("date").w(130).flexNone();
  const count = new Input().numeric({ min: 1, max: 999 }).value("10").w(50).flexNone();
  const setRend = (value: RecurrenceEnd) => {
    recurrenceEnd = value;
    never.checked(value === "never");
    on.checked(value === "on");
    after.checked(value === "after");
  };
  const radioChoice = (radio: Radio, label: string, value: RecurrenceEnd, extra?: Widget) => {
    radio.onChange((checked) => {
      if (checked) setRend(value);
    });
    const labelWidget = new Text(label).style("inline").onClick(() => setRend(value));
    const choice = new Box()
      .flexRow()
      .items("center")
      .gap(4)
      .size(12)
      .cursor("pointer")
      .children([radio, labelWidget])
      .onClick(() => setRend(value));
    if (extra) choice.child(extra);
    return choice;
  };
  const rend = new Box()
    .flexRow()
    .items("center")
    .flexWrap("wrap")
    .gap(10)
    .grow()
    .children([
      radioChoice(never, "Never", "never"),
      radioChoice(on, "On", "on", until),
      radioChoice(after, "After", "after", count).child(new Text("occurrences").style("inline")),
    ]);
  const rendSlot = new Box().grow();
  rendSlot.child(rend);
  const rowRend = formRow("Ends", rendSlot).setHidden(true);

  const notes = new TextArea()
    .rows(5)
    .spellcheck(false)
    .grow()
    .wFull()
    .minW(0)
    .minH(60)
    .resizable("vertical");

  root.children([
    formRow("Title", title),
    formRow("When", when),
    formRow("", allDay),
    formRow("Category", categoryControl),
    formRow("Location", location),
    formRow("Invite", attendees),
    formRow("Repeats", repeats),
    rowByday,
    rowRend,
    formRow("Notes", notes, "start").grow().minH(0),
  ]);

  return {
    root,
    title,
    startDate,
    startTime,
    endDate,
    endTime,
    allDay,
    category,
    categorySwatch,
    location,
    notes,
    freq,
    intervalWrap,
    interval,
    intervalUnit,
    rowByday,
    bydayBoxes,
    rowRend,
    rendValue: () => recurrenceEnd,
    setRend,
    until,
    count,
    attendeeChips,
    attendeeList,
    attendeePicker,
  };
}

export function createEditorDriver(seedVal: unknown): EditorDriver {
  const seed = seedVal as EventSeed;
  const form = buildForm();

  const selectedAttendees = new Map<string, string>();
  for (const attendee of seed.attendees ?? []) {
    selectedAttendees.set(attendee.pubkey, attendee.name || "");
  }
  const newlyInvited = new Set<string>();

  const applyCategory = (value: string) => {
    const category = CATEGORIES.find((item) => item.key === value) ?? CATEGORIES[0];
    form.categorySwatch.background(hex(category.color));
  };
  form.category.onChange(applyCategory);
  form.freq.onChange(() => applyRecurUI(form));
  form.allDay.onChange(() => applyAllDay(form));

  populate(form, seed);
  applyCategory(form.category.getValue());
  applyAllDay(form);
  applyRecurUI(form);

  const renderChips = () => {
    const chips: Widget[] = [];
    for (const [pubkey, name] of selectedAttendees) {
      const remove = new Button()
        .look("ghost")
        .tooltip("Remove")
        .padX(2)
        .padY(0)
        .child(new Icon("cancel"))
        .hover(new Style().foreground(hex("#c93a3a")))
        .onClick(() => {
          selectedAttendees.delete(pubkey);
          newlyInvited.delete(pubkey);
          renderChips();
          void populateAttendeePicker(form, selectedAttendees, newlyInvited, renderChips);
        });
      chips.push(
        new Box()
          .inlineFlex()
          .items("center")
          .gap(4)
          .rounded(10)
          .padL(8)
          .padR(4)
          .padY(1)
          .size(12)
          .background(accent(0.18))
          .border(accent(0.3))
          .children([new Text(name || `${pubkey.slice(0, 12)}…`).style("inline"), remove]),
      );
    }
    form.attendeeChips.replaceChildren(chips);
  };

  renderChips();
  void populateAttendeePicker(form, selectedAttendees, newlyInvited, renderChips);

  return {
    root: form.root,
    collect: () => collect(form, seed, selectedAttendees),
    getInvites: () =>
      [...newlyInvited].map((pubkey) => ({
        pubkey,
        name: selectedAttendees.get(pubkey) || "",
      })),
    focusTitle: () => form.title.focus(),
  };
}

function populate(form: FormWidgets, event: EventSeed): void {
  form.title.value(event.title || "");
  form.location.value(event.location || "");
  form.notes.value(event.notes || "");
  form.category.value(event.category || "personal");
  form.allDay.checked(!!event.allDay);

  const start = new Date(event.dtStart);
  const rawEnd = new Date(event.dtEnd);
  const displayedEnd = event.allDay ? addDays(rawEnd, -1) : rawEnd;
  form.startDate.value(toDateInput(start));
  form.startTime.value(toTimeInput(start));
  form.endDate.value(toDateInput(displayedEnd));
  form.endTime.value(toTimeInput(rawEnd));

  const recurrence = event.recur || null;
  form.freq.value(recurrence?.freq || "none");
  form.interval.value(String(recurrence?.interval || 1));
  if (recurrence?.byday) {
    for (let i = 0; i < WEEKDAY_CODES.length; i++) {
      form.bydayBoxes[i].checked(recurrence.byday.includes(WEEKDAY_CODES[i]));
    }
  } else {
    const seedDay = WEEKDAY_CODES[new Date(event.dtStart).getDay()];
    for (let i = 0; i < WEEKDAY_CODES.length; i++) {
      form.bydayBoxes[i].checked(WEEKDAY_CODES[i] === seedDay);
    }
  }
  if (recurrence?.until) {
    form.setRend("on");
    form.until.value(toDateInput(new Date(recurrence.until)));
  } else if (recurrence?.count) {
    form.setRend("after");
    form.count.value(String(recurrence.count));
  } else {
    form.setRend("never");
  }
  if (!form.until.getValue()) {
    form.until.value(toDateInput(addDays(new Date(event.dtStart), 90)));
  }
}

function applyAllDay(form: FormWidgets): void {
  const disabled = form.allDay.isChecked();
  form.startTime.enabled(!disabled);
  form.endTime.enabled(!disabled);
}

function applyRecurUI(form: FormWidgets): void {
  const frequency = form.freq.getValue();
  const none = frequency === "none";
  form.intervalWrap.setHidden(none);
  form.rowRend.setHidden(none);
  form.rowByday.setHidden(frequency !== "WEEKLY");
  form.intervalUnit.text(
    frequency === "WEEKLY"
      ? "weeks"
      : frequency === "MONTHLY"
        ? "months"
        : frequency === "YEARLY"
          ? "years"
          : "",
  );
}

async function populateAttendeePicker(
  form: FormWidgets,
  selected: Map<string, string>,
  newlyInvited: Set<string>,
  onChange: () => void,
): Promise<void> {
  let peers: Array<{ pubkey: string; screenName?: string; lastSeen?: number }> = [];
  try {
    const { peers: mailPeers } = await import("../../sdk/system/mail.ts");
    peers = mailPeers().sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  } catch (error) {
    console.warn("[calendar] could not load peer roster:", error);
  }

  if (peers.length === 0) {
    form.attendeeList
      .replaceChildren([])
      .child(
        new Text("No known peers yet. Open Buzz or send Mail first.")
          .style("inline")
          .padX(8)
          .padY(6)
          .size(12)
          .foreground(fg(0.6)),
      );
    return;
  }

  const rows = peers
    .filter((peer) => !selected.has(peer.pubkey))
    .map((peer) => {
      const display = peer.screenName || "(unnamed)";
      return new Button(`${display}  ·  ${peer.pubkey.slice(0, 12)}…`)
        .look("ghost")
        .wFull()
        .align("left")
        .padX(8)
        .padY(4)
        .size(13)
        .borderBottom(accent(0.15))
        .hover(new Style().background(accent(0.1)))
        .onClick(() => {
          selected.set(peer.pubkey, peer.screenName || "");
          newlyInvited.add(peer.pubkey);
          form.attendeeList.setHidden(true);
          onChange();
          void populateAttendeePicker(form, selected, newlyInvited, onChange);
        });
    });
  form.attendeeList.replaceChildren(rows);
}

function collect(
  form: FormWidgets,
  seed: EventSeed,
  selectedAttendees: Map<string, string>,
): Record<string, unknown> {
  const allDay = form.allDay.isChecked();
  const startDate = parseDateInput(form.startDate.getValue()) || startOfDay(new Date(seed.dtStart));
  const endDate = parseDateInput(form.endDate.getValue()) || startDate;
  let dtStart: number;
  let dtEnd: number;
  if (allDay) {
    dtStart = startOfDay(startDate).getTime();
    dtEnd = startOfDay(addDays(endDate, 1)).getTime();
  } else {
    const [startHour, startMinute] = parseTimeInput(form.startTime.getValue());
    const [endHour, endMinute] = parseTimeInput(form.endTime.getValue());
    const start = new Date(startDate);
    start.setHours(startHour, startMinute, 0, 0);
    const end = new Date(endDate);
    end.setHours(endHour, endMinute, 0, 0);
    if (end <= start) end.setTime(start.getTime() + 30 * 60_000);
    dtStart = start.getTime();
    dtEnd = end.getTime();
  }

  const recur = collectRecur(form, dtStart);
  const existingAttendees = Array.isArray(seed.attendees) ? seed.attendees : [];
  const attendees = [...selectedAttendees].map(([pubkey, name]) => {
    const previous = existingAttendees.find((attendee) => attendee.pubkey === pubkey);
    return previous
      ? { ...previous, name: name || previous.name }
      : { pubkey, name, rsvp: "pending" };
  });

  return {
    title: form.title.getValue().trim(),
    location: form.location.getValue().trim(),
    notes: form.notes.getValue(),
    category: form.category.getValue() || "other",
    allDay,
    dtStart,
    dtEnd,
    recur,
    exdates: recur ? seed.exdates || [] : [],
    overrides: recur ? seed.overrides || {} : {},
    attendees,
    organizer: seed.organizer || "",
    organizerName: seed.organizerName || "",
  };
}

function collectRecur(form: FormWidgets, dtStart: number): RecurRule | null {
  const freq = form.freq.getValue();
  if (freq === "none") return null;
  const interval = Math.max(1, parseInt(form.interval.getValue(), 10) || 1);
  const rule: RecurRule = { freq, interval };
  if (freq === "WEEKLY") {
    const byday = WEEKDAY_CODES.filter((_, index) => form.bydayBoxes[index].isChecked());
    if (byday.length) rule.byday = byday;
  } else if (freq === "MONTHLY") {
    rule.bymonthday = new Date(dtStart).getDate();
  }

  if (form.rendValue() === "on") {
    const until = parseDateInput(form.until.getValue());
    if (until) {
      until.setHours(23, 59, 59, 999);
      rule.until = until.getTime();
    }
  } else if (form.rendValue() === "after") {
    rule.count = Math.max(1, parseInt(form.count.getValue(), 10) || 1);
  }
  return rule;
}
