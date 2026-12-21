// Calendar event editor form, built entirely from toolkit widgets.

import {
  Box,
  Button,
  ListView,
  dangerColor as danger,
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
import { buddies } from "../../sdk/system/presence.ts";
import { populateAttendeePicker } from "./people-picker.ts";
import type { CalendarFolder } from "./store.ts";
import { meetingPhase, type BuzzMeeting } from "./meeting.ts";
import { now } from "../../sdk/std/time.ts";
import { isMobile } from "../../sdk/system/environment.ts";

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
  privateNote?: string;
  showTitleToBuddies?: boolean;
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
  calendarId?: string;
  meeting?: BuzzMeeting | null;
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
  privateNote: TextArea;
  showTitleToBuddies: Checkbox;
  showTitleRow: Box;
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
  attendeeList: ListView<string>;
  pickerPeople: Map<string, { screenName: string }>;
  pickerWired: boolean;
  pickerGeneration: number;
  attendeePicker: Box;
  calendar: Select;
  inviteRow: Box;
  meetIn: Select | null;
  meetingButton: Button | null;
  meetingPresence: Text | null;
}

export interface EditorDriver {
  root: Box;
  dispose(): void;
  collect(): Record<string, unknown>;
  /** Newly-added (unsaved) attendees to send invites to on Save. */
  getInvites(): Array<{ pubkey: string; name: string }>;
  focusTitle(): void;
  privateNote(): string;
  showTitleToBuddies(): boolean;
  proposedTime(): { dtStart: number; dtEnd: number } | null;
  attendees(): { pubkey: string; name: string }[];
  onAttendeesChange(fn: () => void): () => void;
  timeRange(): { dtStart: number; dtEnd: number; allDay: boolean };
  setTime(dtStart: number, dtEnd: number): void;
}

function formRow(label: string, control: Widget | Widget[], align: "center" | "start" = "center") {
  const row = new Box().flexRow().items(align).gap(8).size(14).minW(0);
  row.child(
    new Text(label)
      .flexNone()
      .textAlign("right")
      .w(isMobile() ? 60 : 70)
      .foreground(fg(0.7))
      .size(13),
  );
  for (const widget of Array.isArray(control) ? control : [control]) row.child(widget);
  return row;
}

function buildForm(
  attendeeCopy: boolean,
  readOnly: boolean,
  seed: EventSeed,
  calendars: CalendarFolder[],
  onFindTime?: () => unknown,
  onOpenRoom?: () => unknown,
  roomTime?: { dtStart: number; dtEnd: number },
): FormWidgets {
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
      ...(attendeeCopy || readOnly
        ? []
        : [new Button("Find a Time…").onClick(() => onFindTime?.())]),
    ]);

  const allDay = new Checkbox("All-day").gap(4).size(13);
  const categorySwatch = new Box().w(10).h(10).rounded(2).flexNone();
  const mobile = isMobile();
  const category = new Select(CATEGORIES.map((item) => ({ value: item.key, label: item.label })))
    .subtleCaret()
    .popupStyle("context")
    .wFull()
    .minW(0)
    .padL(22)
    .flexRow()
    .items("center")
    .gap(6)
    .letterSpacing(0.05);
  const categoryControl = new Box()
    .relative()
    .grow()
    .minW(0)
    .maxW(mobile ? 240 : 140)
    .children([category, categorySwatch.absolute().left(7).top("50%").mT(-5).noPointer()]);
  const location = editorInput(new Input().maxLen(200)).grow().minW(0);

  const attendeeChips = new Box().flexRow().flexWrap("wrap").gap(4);
  const attendeeList = new ListView<string>()
    .empty("No known people yet. Open Buzz or send Mail first.")
    .mT(4)
    .border(accent(0.3))
    .background(bgWindow())
    .maxH(140)
    .scrollY()
    .setHidden(true);
  const attendeePicker = new Box().flexCol().child(
    new Button("+ Add invitee")
      .w("fit-content")
      .minH(mobile ? 36 : 22)
      .padX(mobile ? 12 : 8)
      .padY(mobile ? 6 : 0)
      .size(mobile ? 14 : 13)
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
  const calendar = new Select(
    calendars.filter((item) => !item.pending).map((item) => ({ value: item.id, label: item.name })),
  )
    .value(seed.calendarId || "mine")
    .grow();
  const inviteRow = formRow("Invite", attendees);
  const updateInviteVisibility = () => inviteRow.setHidden(calendar.getValue() !== "mine");
  calendar.onChange(updateInviteVisibility);
  if (attendeeCopy || seed.attendees?.length)
    calendar.enabled(false).tooltip("Events with invitees stay in My Calendar");
  const meetIn = attendeeCopy
    ? null
    : new Select([
        { value: "none", label: "None" },
        { value: "buzz-room", label: "Buzz room" },
      ])
        .value(seed.meeting ? "buzz-room" : "none")
        .grow();
  const meetingButton = seed.meeting
    ? new Button(
        meetingPhase(roomTime || seed, now()) === "over" ? "Minutes" : "Join Room",
      ).onClick(() => onOpenRoom?.())
    : null;
  const meetingPresence = seed.meeting ? new Text("").size(12).foreground(fg(0.65)) : null;
  const meetingControls = new Box().flexRow().flexWrap("wrap").items("center").gap(6).grow();
  if (attendeeCopy) meetingControls.child(new Text("Buzz room"));
  else if (meetIn) meetingControls.child(meetIn);
  if (meetingButton) meetingControls.child(meetingButton);
  if (meetingPresence) meetingControls.child(meetingPresence);
  const meetingRow = formRow("Meet in", meetingControls).setHidden(
    attendeeCopy ? !seed.meeting : calendar.getValue() !== "mine",
  );
  const showTitleToBuddies = new Checkbox("Show title to buddies").checked(
    !!seed.showTitleToBuddies,
  );
  const showTitleRow = formRow(
    "",
    new Box()
      .flexCol()
      .gap(2)
      .child(showTitleToBuddies)
      .child(
        new Text(
          "Buzz shows everyone on YoreNet that you're in a meeting until it ends. Tick this to show the title too.",
        )
          .size(11)
          .foreground(fg(0.6))
          .wrap(),
      ),
  );
  showTitleRow.setHidden(!attendeeCopy);
  calendar.onChange(() => {
    meetingRow.setHidden(attendeeCopy ? !seed.meeting : calendar.getValue() !== "mine");
  });
  meetIn?.onChange((value) => {
    meetingButton?.setHidden(value !== "buzz-room");
    meetingPresence?.setHidden(value !== "buzz-room");
  });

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
  const recurrenceEndGroup = `calendar-recurrence-end-${String(++recurrenceEndGroupSequence)}`;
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
    const labelWidget = new Text(label).style("inline").onClick(() => {
      setRend(value);
    });
    const choice = new Box()
      .flexRow()
      .items("center")
      .gap(4)
      .size(12)
      .cursor("pointer")
      .children([radio, labelWidget])
      .onClick(() => {
        setRend(value);
      });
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

  const privateNote = new TextArea().rows(4).wFull().minH(50).resizable("vertical");
  if (attendeeCopy)
    root.child(
      new Text(`Organized by ${seed.organizerName || "(unknown)"}`)
        .size(14)
        .weight(700)
        .foreground(accent())
        .padY(4),
    );
  const notesRow = formRow("Notes", notes, "start");
  if (attendeeCopy) notes.h(64).resizable("none");
  else notesRow.grow().minH(0);
  root.children([
    formRow("Title", title),
    formRow("Calendar", calendar),
    formRow("When", when),
    formRow("", allDay),
    formRow("Category", categoryControl),
    formRow("Location", location),
    inviteRow,
    meetingRow,
    showTitleRow,
    formRow("Repeats", repeats),
    rowByday,
    rowRend,
    notesRow,
  ]);
  updateInviteVisibility();
  if (attendeeCopy) {
    root.child(formRow("Private note", privateNote, "start"));
    for (const control of [
      title,
      location,
      notes,
      category,
      allDay,
      freq,
      interval,
      until,
      count,
      ...bydayBoxes,
    ])
      control.enabled(false);
    attendeePicker.setHidden(true);
    // Time fields stay available solely for a counterproposal; Save confirms it.
  }
  if (readOnly) {
    for (const control of [
      title,
      startDate,
      startTime,
      endDate,
      endTime,
      allDay,
      category,
      location,
      notes,
      privateNote,
      freq,
      interval,
      until,
      count,
      calendar,
      ...bydayBoxes,
    ])
      control.enabled(false);
    attendeePicker.setHidden(true);
  }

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
    privateNote,
    showTitleToBuddies,
    showTitleRow,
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
    pickerPeople: new Map(),
    pickerWired: false,
    pickerGeneration: 0,
    attendeePicker,
    calendar,
    inviteRow,
    meetIn,
    meetingButton,
    meetingPresence,
  };
}

export function createEditorDriver(
  seedVal: unknown,
  opts: {
    attendeeCopy?: boolean;
    readOnly?: boolean;
    calendars?: CalendarFolder[];
    onFindTime?: () => unknown;
    onOpenRoom?: () => unknown;
    roomTime?: { dtStart: number; dtEnd: number };
    me?: string;
  } = {},
): EditorDriver {
  const seed = seedVal as EventSeed;
  const form = buildForm(
    !!opts.attendeeCopy,
    !!opts.readOnly,
    seed,
    opts.calendars || [{ v: 1, id: "mine", name: "My Calendar", color: "accent", path: "" }],
    opts.onFindTime,
    opts.onOpenRoom,
    opts.roomTime,
  );

  const attendeeListeners = new Set<() => void>();
  const selectedAttendees = new Map<string, string>();
  for (const attendee of seed.attendees ?? []) {
    selectedAttendees.set(attendee.pubkey, attendee.name || "");
  }
  const newlyInvited = new Set<string>();

  const applyCategory = (value: string) => {
    const category = CATEGORIES.find((item) => item.key === value) ?? CATEGORIES[0];
    if (!category) throw new Error("Calendar category palette is empty");
    form.categorySwatch.background(hex(category.color));
  };
  form.category.onChange(applyCategory);
  form.freq.onChange(() => {
    applyRecurUI(form);
  });
  form.allDay.onChange(() => {
    applyAllDay(form);
  });

  populate(form, seed);
  applyCategory(form.category.getValue());
  applyAllDay(form);
  applyRecurUI(form);
  if (opts.readOnly) for (const control of [form.startTime, form.endTime]) control.enabled(false);

  let meetingLabelTimer: ReturnType<typeof setTimeout> | null = null;
  const updateMeetingLabel = () => {
    if (!form.meetingButton) return;
    const time = opts.roomTime || seed;
    const over = meetingPhase(time, now()) === "over";
    form.meetingButton.text(over ? "Minutes" : "Join Room");
    if (!over)
      meetingLabelTimer = setTimeout(
        updateMeetingLabel,
        Math.min(60_000, Math.max(1, time.dtEnd - now())),
      );
  };
  updateMeetingLabel();

  const updateShowTitleRow = () => {
    form.showTitleRow.setHidden(
      !opts.attendeeCopy && (form.calendar.getValue() !== "mine" || selectedAttendees.size === 0),
    );
  };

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
          if (!opts.attendeeCopy)
            void populateAttendeePicker(form, selectedAttendees, newlyInvited, renderChips);
        });
      const previous = seed.attendees?.find((a) => a.pubkey === pubkey);
      const rsvp = previous?.rsvp || "pending";
      const statusIcon = new Icon(
        rsvp === "accepted" ? "check" : rsvp === "declined" ? "close" : "clock",
      )
        .size(12)
        .tooltip(`RSVP: ${rsvp}`)
        .foreground(rsvp === "declined" ? danger() : accent());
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
          .children([
            statusIcon,
            new Text(name || `${pubkey.slice(0, 12)}…`).style("inline"),
            ...(opts.attendeeCopy ? [] : [remove]),
          ]),
      );
    }
    form.attendeeChips.replaceChildren(chips);
    form.meetIn?.enabled(selectedAttendees.size > 0 && form.calendar.getValue() === "mine");
    if (form.meetIn && !selectedAttendees.size) {
      form.meetIn.value("none");
      form.meetingButton?.setHidden(true);
      form.meetingPresence?.setHidden(true);
    }
    updateShowTitleRow();
    for (const fn of attendeeListeners) fn();
  };

  // Private room names are omitted from the public presence roster.
  form.meetingPresence?.text("Room members are private");

  form.calendar.onChange(() => {
    if (form.calendar.getValue() !== "mine") {
      selectedAttendees.clear();
      newlyInvited.clear();
      form.attendeeList.setHidden(true);
    }
    renderChips();
  });
  form.meetIn?.onChange(updateShowTitleRow);

  renderChips();
  const stopBuddies = buddies.on(() => {
    if (!opts.attendeeCopy && !opts.readOnly)
      void populateAttendeePicker(form, selectedAttendees, newlyInvited, renderChips);
  });
  if (!opts.attendeeCopy && !opts.readOnly)
    void populateAttendeePicker(form, selectedAttendees, newlyInvited, renderChips);

  return {
    root: form.root,
    dispose: () => {
      if (meetingLabelTimer) clearTimeout(meetingLabelTimer);
      stopBuddies();
    },
    collect: () => collect(form, seed, selectedAttendees),
    getInvites: () =>
      form.calendar.getValue() !== "mine"
        ? []
        : [...newlyInvited].map((pubkey) => ({
            pubkey,
            name: selectedAttendees.get(pubkey) || "",
          })),
    focusTitle: () => form.title.focus(),
    privateNote: () => form.privateNote.getValue(),
    showTitleToBuddies: () => form.showTitleToBuddies.isChecked(),
    proposedTime: () => {
      const data = collect(form, seed, selectedAttendees);
      return data.dtStart !== seed.dtStart || data.dtEnd !== seed.dtEnd
        ? { dtStart: data.dtStart as number, dtEnd: data.dtEnd as number }
        : null;
    },
    attendees: () => [...selectedAttendees].map(([pubkey, name]) => ({ pubkey, name })),
    onAttendeesChange: (fn) => {
      attendeeListeners.add(fn);
      return () => attendeeListeners.delete(fn);
    },
    timeRange: () => {
      const data = collect(form, seed, selectedAttendees);
      return {
        dtStart: data.dtStart as number,
        dtEnd: data.dtEnd as number,
        allDay: data.allDay as boolean,
      };
    },
    setTime: (dtStart, dtEnd) => {
      form.allDay.checked(false);
      form.startDate.value(toDateInput(new Date(dtStart)));
      form.startTime.value(toTimeInput(new Date(dtStart)));
      form.endDate.value(toDateInput(new Date(dtEnd)));
      form.endTime.value(toTimeInput(new Date(dtEnd)));
      applyAllDay(form);
    },
  };
}

function populate(form: FormWidgets, event: EventSeed): void {
  form.title.value(event.title || "");
  form.location.value(event.location || "");
  form.notes.value(event.notes || "");
  form.privateNote.value(event.privateNote || "");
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
      const box = form.bydayBoxes[i];
      const weekday = WEEKDAY_CODES[i];
      if (!box || !weekday) throw new RangeError(`Calendar weekday index ${String(i)} is missing`);
      box.checked(recurrence.byday.includes(weekday));
    }
  } else {
    const seedDay = WEEKDAY_CODES[new Date(event.dtStart).getDay()];
    for (let i = 0; i < WEEKDAY_CODES.length; i++) {
      const box = form.bydayBoxes[i];
      const weekday = WEEKDAY_CODES[i];
      if (!box || !weekday) throw new RangeError(`Calendar weekday index ${String(i)} is missing`);
      box.checked(weekday === seedDay);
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
  const shared = form.calendar.getValue() !== "mine";
  const attendees = (shared ? [] : [...selectedAttendees]).map(([pubkey, name]) => {
    const previous = existingAttendees.find((attendee) => attendee.pubkey === pubkey);
    return previous
      ? { ...previous, name: name || previous.name }
      : { pubkey, name, rsvp: "pending" };
  });

  return {
    calendarId: form.calendar.getValue() || "mine",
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
    showTitleToBuddies: shared ? undefined : form.showTitleToBuddies.isChecked(),
    meeting:
      shared || !attendees.length || form.meetIn?.getValue() === "none"
        ? null
        : seed.meeting || "buzz-room",
    organizer: shared ? "" : seed.organizer || "",
    organizerName: shared ? "" : seed.organizerName || "",
  };
}

function collectRecur(form: FormWidgets, dtStart: number): RecurRule | null {
  const freq = form.freq.getValue();
  if (freq === "none") return null;
  const interval = Math.max(1, parseInt(form.interval.getValue(), 10) || 1);
  const rule: RecurRule = { freq, interval };
  if (freq === "WEEKLY") {
    const byday = WEEKDAY_CODES.filter((_, index) => {
      const box = form.bydayBoxes[index];
      if (!box) throw new RangeError(`Calendar weekday checkbox ${String(index)} is missing`);
      return box.isChecked();
    });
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
