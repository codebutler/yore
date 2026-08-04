// calendar-editor-window.ts — the Calendar event-editor's driver. The
// toolkit view (editor-view.ts) owns the window shell + Delete/Cancel/Save
// actions; this file owns the whole event FORM (title / start+end date+time /
// all-day checkbox / category + repeats custom-selects / location / notes /
// recurrence radios+inputs / attendee chips+picker) — all controls the toolkit
// has no widget for. The logic is ported verbatim from the classic editor.js
// (makeSelect / populate / collect / recurrence / attendees). index.ts drives
// it: it builds the seed, creates the driver against the form host, and on Save
// reads driver.collect() + driver.getInvites(). DOM-free (#627 Phase 3):
// checked with the no-DOM lib by tsconfig.nodom.json, built entirely on the
// `sdk/platform/dom.ts` `El` handle — the `.hostEl()` element arrives as
// `unknown` and is wrapped once via `wrapUnknown`, never cast to a DOM type.

import { openContextMenu } from "../../../sdk/gui/menu.ts";
import { wrapUnknown, createEl, type El } from "../../../sdk/platform/dom.ts";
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

let counter = 0;

// The event-record shapes this editor reads/writes (calendar-model records are
// still loosely typed — payload typing is a separate burn-down, so the seed
// arrives as `unknown` and is sliced structurally here).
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

// A `.cal-select-btn` control's three parts (see `buildSelectBtn`/`makeSelect`).
interface SelectBtnEls {
  button: El;
  label: El;
  swatch: El | null;
}

// The form controls, resolved once at build. `rend` is the 3-way "ends"
// radio group (never/on/after), tracked as a small object instead of a
// NodeList — we build the radios ourselves, so there's no need to re-query
// or read a `value` attribute back off them.
interface FormEls {
  title: El;
  startDate: El;
  startTime: El;
  endDate: El;
  endTime: El;
  allDay: El;
  category: SelectBtnEls;
  location: El;
  notes: El;
  freq: SelectBtnEls;
  intervalWrap: El;
  interval: El;
  intervalUnit: El;
  rowByday: El;
  byday: El;
  rowRend: El;
  rend: { never: El; on: El; after: El };
  until: El;
  count: El;
  attendeeChips: El;
  attendeeList: El;
  attendeeDetails: El;
}

type SelectHandle = {
  setValue: (v: string, o?: { fireChange?: boolean }) => void;
  getValue: () => string;
};

export interface EditorDriver {
  collect(): Record<string, unknown>;
  /** Newly-added (unsaved) attendees to send invites to on Save. */
  getInvites(): Array<{ pubkey: string; name: string }>;
  focusTitle(): void;
}

export function createEditorDriver(formHostEl: unknown, seedVal: unknown): EditorDriver {
  const host = wrapUnknown(formHostEl);
  const seed = seedVal as EventSeed;
  host.adopt(EDITOR_CONTENT_CSS);
  const n = ++counter;

  const root = createEl("div");
  root.addClass("cal-editor-body");
  host.append(root);

  const { els, bydayBoxes } = buildForm(root, n);

  // Selected attendees for this edit session — pubkey → name.
  const selectedAttendees = new Map<string, string>();
  if (seed.attendees && Array.isArray(seed.attendees)) {
    for (const a of seed.attendees!) selectedAttendees.set(a.pubkey, a.name || "");
  }
  const newlyInvited = new Set<string>();

  const freqSelect = makeSelect(
    els.freq.button,
    els.freq.label,
    null,
    [
      { value: "none", label: "Does not repeat" },
      { value: "WEEKLY", label: "Weekly" },
      { value: "MONTHLY", label: "Monthly" },
      { value: "YEARLY", label: "Yearly" },
    ],
    () => applyRecurUI(els),
  );
  const categorySelect = makeSelect(
    els.category.button,
    els.category.label,
    els.category.swatch,
    CATEGORIES.map((c) => ({ value: c.key, label: c.label, swatch: c.color })),
  );

  populate(els, bydayBoxes, seed, freqSelect, categorySelect);
  applyAllDay(els);
  applyRecurUI(els);

  els.allDay.on("change", () => applyAllDay(els));

  populateAttendeePicker(els, selectedAttendees, newlyInvited, renderChips);
  renderChips();
  function renderChips(): void {
    els.attendeeChips.clearChildren();
    for (const [pubkey, name] of selectedAttendees) {
      const chip = createEl("span");
      chip.addClass("cal-editor-attendee-chip");
      chip.text(name || pubkey.slice(0, 12) + "…");
      const x = createEl("button");
      x.attr("type", "button");
      x.addClass("cal-editor-attendee-x");
      const xIcon = createEl("span");
      xIcon.addClass("px-icon");
      xIcon.addClass("px-cancel");
      x.append(xIcon);
      x.attr("title", "Remove");
      x.on("click", () => {
        selectedAttendees.delete(pubkey);
        newlyInvited.delete(pubkey);
        renderChips();
        populateAttendeePicker(els, selectedAttendees, newlyInvited, renderChips);
      });
      chip.append(x);
      els.attendeeChips.append(chip);
    }
  }

  return {
    collect: () => collect(els, bydayBoxes, seed, selectedAttendees, freqSelect, categorySelect),
    getInvites: () =>
      [...newlyInvited].map((pk) => ({ pubkey: pk, name: selectedAttendees.get(pk) || "" })),
    focusTitle: () => els.title.focus(),
  };
}

// ── form construction (verbatim structure of the classic editor.js markup,
// built directly with `El` instead of an innerHTML template + querySelector) ──

function labeledRow(labelText: string, extraClass?: string): { row: El; label: El } {
  const row = createEl("div");
  row.addClass("cal-editor-row");
  if (extraClass) row.addClass(extraClass);
  const label = createEl("span");
  label.addClass("cal-editor-label");
  label.text(labelText);
  row.append(label);
  return { row, label };
}

function buildSelectBtn(cls: string, withSwatch: boolean): SelectBtnEls {
  const button = createEl("button");
  button.attr("type", "button");
  button.addClass(cls);
  button.addClass("cal-select-btn");
  let swatch: El | null = null;
  if (withSwatch) {
    swatch = createEl("span");
    swatch.addClass("cal-select-swatch");
    button.append(swatch);
  }
  const label = createEl("span");
  label.addClass("cal-select-label");
  button.append(label);
  const caret = createEl("span");
  caret.addClass("cal-select-caret");
  caret.addClass("px-icon");
  caret.addClass("px-chevron-down");
  button.append(caret);
  return { button, label, swatch };
}

function buildByday(): { host: El; boxes: El[] } {
  const host = createEl("div");
  host.addClass("cal-editor-byday");
  const boxes: El[] = [];
  for (let i = 0; i < WEEKDAY_CODES.length; i++) {
    const lbl = createEl("label");
    lbl.addClass("cal-editor-byday-day");
    const cb = createEl("input");
    cb.attr("type", "checkbox");
    cb.attr("value", WEEKDAY_CODES[i]);
    const text = createEl("span");
    text.text(WEEKDAY_SHORT[i]);
    lbl.append(cb);
    lbl.append(text);
    host.append(lbl);
    boxes.push(cb);
  }
  return { host, boxes };
}

function buildForm(root: El, n: number): { els: FormEls; bydayBoxes: El[] } {
  // Title
  const { row: titleRow } = labeledRow("Title");
  const title = createEl("input");
  title.attr("type", "text");
  title.addClass("cal-editor-title");
  title.attr("maxlength", "120");
  title.attr("placeholder", "(no title)");
  titleRow.append(title);
  root.append(titleRow);

  // When
  const { row: whenRow } = labeledRow("When");
  const whenWrap = createEl("div");
  whenWrap.addClass("cal-editor-when");
  const startDate = createEl("input");
  startDate.attr("type", "date");
  startDate.addClass("cal-editor-start-date");
  const startTime = createEl("input");
  startTime.attr("type", "time");
  startTime.addClass("cal-editor-start-time");
  const dash = createEl("span");
  dash.addClass("cal-editor-dash");
  dash.text("→");
  const endDate = createEl("input");
  endDate.attr("type", "date");
  endDate.addClass("cal-editor-end-date");
  const endTime = createEl("input");
  endTime.attr("type", "time");
  endTime.addClass("cal-editor-end-time");
  whenWrap.append(startDate);
  whenWrap.append(startTime);
  whenWrap.append(dash);
  whenWrap.append(endDate);
  whenWrap.append(endTime);
  whenRow.append(whenWrap);
  root.append(whenRow);

  // All-day
  const { row: allDayRow } = labeledRow("");
  const allDayLabel = createEl("label");
  allDayLabel.addClass("cal-editor-checkbox");
  const allDay = createEl("input");
  allDay.attr("type", "checkbox");
  allDay.addClass("cal-editor-allday");
  const allDaySpan = createEl("span");
  allDaySpan.text("All-day");
  allDayLabel.append(allDay);
  allDayLabel.append(allDaySpan);
  allDayRow.append(allDayLabel);
  root.append(allDayRow);

  // Category
  const { row: categoryRow } = labeledRow("Category");
  const category = buildSelectBtn("cal-editor-category", true);
  categoryRow.append(category.button);
  root.append(categoryRow);

  // Location
  const { row: locationRow } = labeledRow("Location");
  const location = createEl("input");
  location.attr("type", "text");
  location.addClass("cal-editor-location");
  location.attr("maxlength", "200");
  locationRow.append(location);
  root.append(locationRow);

  // Invite
  const { row: inviteRow } = labeledRow("Invite");
  const attendeesWrap = createEl("div");
  attendeesWrap.addClass("cal-editor-attendees");
  const attendeeChips = createEl("div");
  attendeeChips.addClass("cal-editor-attendee-chips");
  const attendeeDetails = createEl("details");
  attendeeDetails.addClass("cal-editor-attendee-picker");
  const attendeeSummary = createEl("summary");
  attendeeSummary.addClass("cal-btn");
  attendeeSummary.text("+ Add invitee");
  const attendeeList = createEl("div");
  attendeeList.addClass("cal-editor-attendee-list");
  attendeeDetails.append(attendeeSummary);
  attendeeDetails.append(attendeeList);
  attendeesWrap.append(attendeeChips);
  attendeesWrap.append(attendeeDetails);
  inviteRow.append(attendeesWrap);
  root.append(inviteRow);

  // Repeats
  const { row: repeatsRow } = labeledRow("Repeats");
  const repeatWrap = createEl("div");
  repeatWrap.addClass("cal-editor-repeat");
  const freq = buildSelectBtn("cal-editor-freq", false);
  const intervalWrap = createEl("span");
  intervalWrap.addClass("cal-editor-interval-wrap");
  intervalWrap.setHidden(true);
  const everyLabel = createEl("span");
  everyLabel.text("every ");
  const interval = createEl("input");
  interval.attr("type", "number");
  interval.addClass("cal-editor-interval");
  interval.attr("min", "1");
  interval.attr("max", "99");
  interval.setValue("1");
  const intervalUnit = createEl("span");
  intervalUnit.addClass("cal-editor-interval-unit");
  intervalWrap.append(everyLabel);
  intervalWrap.append(interval);
  intervalWrap.append(intervalUnit);
  repeatWrap.append(freq.button);
  repeatWrap.append(intervalWrap);
  repeatsRow.append(repeatWrap);
  root.append(repeatsRow);

  // On (byday)
  const { row: rowByday } = labeledRow("On", "cal-editor-row-byday");
  rowByday.setHidden(true);
  const { host: byday, boxes: bydayBoxes } = buildByday();
  rowByday.append(byday);
  root.append(rowByday);

  // Ends
  const { row: rowRend } = labeledRow("Ends", "cal-editor-row-rend");
  rowRend.setHidden(true);
  const rendWrap = createEl("div");
  rendWrap.addClass("cal-editor-rend");
  const rendName = "cal-rend-" + n;

  const neverLabel = createEl("label");
  neverLabel.addClass("cal-editor-checkbox");
  const rendNever = createEl("input");
  rendNever.attr("type", "radio");
  rendNever.attr("name", rendName);
  rendNever.attr("value", "never");
  rendNever.setChecked(true);
  const neverText = createEl("span");
  neverText.text("Never");
  neverLabel.append(rendNever);
  neverLabel.append(neverText);

  const onLabel = createEl("label");
  onLabel.addClass("cal-editor-checkbox");
  const rendOn = createEl("input");
  rendOn.attr("type", "radio");
  rendOn.attr("name", rendName);
  rendOn.attr("value", "on");
  const onText = createEl("span");
  onText.text("On");
  const until = createEl("input");
  until.attr("type", "date");
  until.addClass("cal-editor-until");
  onLabel.append(rendOn);
  onLabel.append(onText);
  onLabel.append(until);

  const afterLabel = createEl("label");
  afterLabel.addClass("cal-editor-checkbox");
  const rendAfter = createEl("input");
  rendAfter.attr("type", "radio");
  rendAfter.attr("name", rendName);
  rendAfter.attr("value", "after");
  const afterText = createEl("span");
  afterText.text("After");
  const count = createEl("input");
  count.attr("type", "number");
  count.addClass("cal-editor-count");
  count.attr("min", "1");
  count.attr("max", "999");
  count.setValue("10");
  const occurrencesText = createEl("span");
  occurrencesText.text("occurrences");
  afterLabel.append(rendAfter);
  afterLabel.append(afterText);
  afterLabel.append(count);
  afterLabel.append(occurrencesText);

  rendWrap.append(neverLabel);
  rendWrap.append(onLabel);
  rendWrap.append(afterLabel);
  rowRend.append(rendWrap);
  root.append(rowRend);

  // Notes
  const { row: notesRow } = labeledRow("Notes", "cal-editor-row-notes");
  const notes = createEl("textarea");
  notes.addClass("cal-editor-notes");
  notes.attr("rows", "5");
  notes.attr("spellcheck", "false");
  notesRow.append(notes);
  root.append(notesRow);

  return {
    els: {
      title,
      startDate,
      startTime,
      endDate,
      endTime,
      allDay,
      category,
      location,
      notes,
      freq,
      intervalWrap,
      interval,
      intervalUnit,
      rowByday,
      byday,
      rowRend,
      rend: { never: rendNever, on: rendOn, after: rendAfter },
      until,
      count,
      attendeeChips,
      attendeeList,
      attendeeDetails,
    },
    bydayBoxes,
  };
}

// Wire a `.cal-select-btn` so it behaves like a select: clicking opens the
// project context menu; picking an item updates the dataset value + the
// label (and swatch, when the button has one).
function makeSelect(
  button: El,
  labelEl: El,
  swatchEl: El | null,
  options: Array<{ value: string; label: string; swatch?: string }>,
  onChange?: (value: string) => void,
): SelectHandle {
  function setValue(value: string, { fireChange = false }: { fireChange?: boolean } = {}): void {
    const opt = options.find((o) => o.value === value) || options[0];
    button.setData("value", opt.value);
    labelEl.text(opt.label);
    if (swatchEl) {
      if (opt.swatch) {
        swatchEl.style("background", opt.swatch);
        swatchEl.setHidden(false);
      } else {
        swatchEl.setHidden(true);
      }
    }
    if (fireChange && onChange) onChange(opt.value);
  }
  button.on("click", (e) => {
    e.preventDefault();
    const rect = button.measure();
    openContextMenu(
      rect.left,
      rect.bottom + 2,
      options.map((opt) => ({
        label: opt.label,
        action: () => setValue(opt.value, { fireChange: true }),
      })),
    );
  });
  setValue(options[0].value);
  return { setValue, getValue: () => button.getData("value")! };
}

function populate(
  els: FormEls,
  bydayBoxes: El[],
  e: EventSeed,
  freqSelect: SelectHandle,
  categorySelect: SelectHandle,
): void {
  els.title.setValue(e.title || "");
  els.location.setValue(e.location || "");
  els.notes.setValue(e.notes || "");
  categorySelect.setValue(e.category || "personal");
  els.allDay.setChecked(!!e.allDay);
  const start = new Date(e.dtStart);
  const endRaw = new Date(e.dtEnd);
  const endDisplay = e.allDay ? addDays(endRaw, -1) : endRaw;
  els.startDate.setValue(toDateInput(start));
  els.startTime.setValue(toTimeInput(start));
  els.endDate.setValue(toDateInput(endDisplay));
  els.endTime.setValue(toTimeInput(endRaw));

  const r = e.recur || null;
  freqSelect.setValue(r?.freq || "none");
  els.interval.setValue(String(r?.interval || 1));
  if (r?.byday) {
    for (let i = 0; i < WEEKDAY_CODES.length; i++) {
      bydayBoxes[i].setChecked(r.byday.includes(WEEKDAY_CODES[i]));
    }
  } else {
    const seedDow = WEEKDAY_CODES[new Date(e.dtStart).getDay()];
    for (let i = 0; i < WEEKDAY_CODES.length; i++) {
      bydayBoxes[i].setChecked(WEEKDAY_CODES[i] === seedDow);
    }
  }
  if (r?.until) {
    els.rend.on.setChecked(true);
    els.until.setValue(toDateInput(new Date(r.until)));
  } else if (r?.count) {
    els.rend.after.setChecked(true);
    els.count.setValue(String(r.count));
  } else {
    els.rend.never.setChecked(true);
  }
  if (!els.until.getValue()) els.until.setValue(toDateInput(addDays(new Date(e.dtStart), 90)));
}

function applyAllDay(els: FormEls): void {
  const off = els.allDay.getChecked();
  els.startTime.setDisabled(off);
  els.endTime.setDisabled(off);
}

function applyRecurUI(els: FormEls): void {
  const f = els.freq.button.getData("value") || "none";
  const off = f === "none";
  els.intervalWrap.setHidden(off);
  els.rowRend.setHidden(off);
  els.rowByday.setHidden(f !== "WEEKLY");
  els.intervalUnit.text(
    f === "WEEKLY" ? "weeks" : f === "MONTHLY" ? "months" : f === "YEARLY" ? "years" : "",
  );
}

async function populateAttendeePicker(
  els: FormEls,
  selected: Map<string, string>,
  newlyInvited: Set<string>,
  onChange: () => void,
): Promise<void> {
  els.attendeeList.clearChildren();
  let peers: Array<{ pubkey: string; screenName?: string; lastSeen?: number }> = [];
  try {
    const { getKnownPeers } = await import("../../mail/net.ts");
    peers = getKnownPeers().sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  } catch (e) {
    console.warn("[calendar] could not load peer roster:", e);
  }
  if (peers.length === 0) {
    const empty = createEl("div");
    empty.addClass("cal-editor-attendee-empty");
    empty.text("No known peers yet. Open Buzz or send Mail first.");
    els.attendeeList.append(empty);
    return;
  }
  for (const peer of peers) {
    if (selected.has(peer.pubkey)) continue;
    const row = createEl("button");
    row.attr("type", "button");
    row.addClass("cal-editor-attendee-option");
    const display = peer.screenName || "(unnamed)";
    row.text(display + "  ·  " + peer.pubkey.slice(0, 12) + "…");
    row.on("click", () => {
      selected.set(peer.pubkey, peer.screenName || "");
      newlyInvited.add(peer.pubkey);
      els.attendeeDetails.removeAttr("open");
      onChange();
      void populateAttendeePicker(els, selected, newlyInvited, onChange);
    });
    els.attendeeList.append(row);
  }
}

function collect(
  els: FormEls,
  bydayBoxes: El[],
  seed: EventSeed,
  selectedAttendees: Map<string, string>,
  freqSelect: SelectHandle,
  categorySelect: SelectHandle,
): Record<string, unknown> {
  const allDay = els.allDay.getChecked();
  const sd = parseDateInput(els.startDate.getValue()) || startOfDay(new Date(seed.dtStart));
  const ed = parseDateInput(els.endDate.getValue()) || sd;
  let dtStart: number, dtEnd: number;
  if (allDay) {
    dtStart = startOfDay(sd).getTime();
    dtEnd = startOfDay(addDays(ed, 1)).getTime();
  } else {
    const [sh, sm] = parseTimeInput(els.startTime.getValue());
    const [eh, em] = parseTimeInput(els.endTime.getValue());
    const start = new Date(sd);
    start.setHours(sh, sm, 0, 0);
    const end = new Date(ed);
    end.setHours(eh, em, 0, 0);
    if (end <= start) end.setTime(start.getTime() + 30 * 60_000);
    dtStart = start.getTime();
    dtEnd = end.getTime();
  }
  const recur = collectRecur(els, bydayBoxes, dtStart, freqSelect);
  const existingAttendees = Array.isArray(seed.attendees) ? seed.attendees : [];
  const attendees = [...selectedAttendees].map(([pubkey, name]) => {
    const prev = existingAttendees.find((a) => a.pubkey === pubkey);
    return prev ? { ...prev, name: name || prev.name } : { pubkey, name, rsvp: "pending" };
  });
  return {
    title: els.title.getValue().trim(),
    location: els.location.getValue().trim(),
    notes: els.notes.getValue(),
    category: categorySelect.getValue() || "other",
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

function collectRecur(
  els: FormEls,
  bydayBoxes: El[],
  dtStart: number,
  freqSelect: SelectHandle,
): RecurRule | null {
  const freq = freqSelect.getValue();
  if (freq === "none") return null;
  const interval = Math.max(1, parseInt(els.interval.getValue(), 10) || 1);
  const rule: RecurRule = { freq, interval };
  if (freq === "WEEKLY") {
    const byday: string[] = [];
    for (let i = 0; i < WEEKDAY_CODES.length; i++) {
      if (bydayBoxes[i].getChecked()) byday.push(WEEKDAY_CODES[i]);
    }
    if (byday.length) rule.byday = byday;
  } else if (freq === "MONTHLY") {
    rule.bymonthday = new Date(dtStart).getDate();
  }
  const rendChecked = els.rend.on.getChecked()
    ? "on"
    : els.rend.after.getChecked()
      ? "after"
      : "never";
  if (rendChecked === "on") {
    const until = parseDateInput(els.until.getValue());
    if (until) {
      until.setHours(23, 59, 59, 999);
      rule.until = until.getTime();
    }
  } else if (rendChecked === "after") {
    const nn = Math.max(1, parseInt(els.count.getValue(), 10) || 1);
    rule.count = nn;
  }
  return rule;
}

// The classic editor style.css rules that PAINT the form, minus the actions
// row (a toolkit widget now) + the outer window frame. Adopted into the editor
// window's shadow root.
const EDITOR_CONTENT_CSS = `
  .cal-editor-body {
    display: flex;
    flex-direction: column;
    padding: 10px;
    gap: 8px;
    box-sizing: border-box;
    background: var(--bg-window);
    color: rgb(var(--c-fg));
    font-family: 'VT323', monospace;
  }
  .cal-editor-body [hidden] { display: none !important; }
  .cal-editor-row {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 14px;
  }
  .cal-editor-row-notes {
    align-items: flex-start;
    flex: 1 1 auto;
    min-height: 0;
  }
  .cal-editor-label {
    flex: 0 0 70px;
    color: rgb(var(--c-fg) / 0.7);
    font-size: 13px;
    text-align: right;
  }
  .cal-editor-title,
  .cal-editor-location { flex: 1 1 auto; min-width: 0; }
  .cal-editor-notes {
    flex: 1 1 auto;
    width: 100%;
    resize: vertical;
    min-height: 60px;
    min-width: 0;
  }
  .cal-btn {
    height: 22px;
    padding: 0 8px;
    font-size: 14px;
    line-height: 1;
    border-radius: 2px;
  }
  .cal-select-btn {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex: 1 1 auto;
    min-width: 0;
    text-align: left;
    background: var(--bg-input);
    padding: 4px 6px;
    cursor: var(--cursor-pointer);
  }
  .cal-select-label {
    flex: 1 1 auto;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .cal-select-caret {
    flex: 0 0 auto;
    color: rgb(var(--c-fg) / 0.55);
    font-size: 11px;
  }
  .cal-select-swatch {
    flex: 0 0 auto;
    width: 10px;
    height: 10px;
    border-radius: 2px;
  }
  .cal-editor-when {
    display: flex;
    gap: 4px;
    align-items: center;
    flex-wrap: wrap;
    flex: 1 1 auto;
  }
  .cal-editor-when input[type="date"] { flex: 0 1 120px; }
  .cal-editor-when input[type="time"] { flex: 0 1 90px; }
  .cal-editor-dash { color: rgb(var(--c-fg) / 0.5); }
  .cal-editor-checkbox {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 13px;
    cursor: var(--cursor-pointer);
  }
  .cal-editor-category { flex: 0 1 auto; min-width: 140px; }
  .cal-editor-repeat {
    display: flex;
    align-items: center;
    gap: 6px;
    flex-wrap: wrap;
    flex: 1 1 auto;
  }
  .cal-editor-interval-wrap {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 13px;
  }
  .cal-editor-interval { width: 50px; }
  .cal-editor-byday { display: inline-flex; gap: 4px; flex-wrap: wrap; }
  .cal-editor-byday-day {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    font-size: 12px;
    padding: 1px 4px;
    border: 1px solid rgb(var(--c-accent) / 0.3);
    border-radius: 2px;
    cursor: var(--cursor-pointer);
  }
  .cal-editor-byday-day input { margin: 0; }
  .cal-editor-rend {
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
    flex: 1 1 auto;
    font-size: 12px;
  }
  .cal-editor-rend input[type="date"] { width: 130px; }
  .cal-editor-rend input[type="number"] { width: 50px; }
  .cal-editor-attendees {
    flex: 1 1 auto;
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
  }
  .cal-editor-attendee-chips { display: flex; flex-wrap: wrap; gap: 4px; }
  .cal-editor-attendee-chip {
    background: rgb(var(--c-accent) / 0.18);
    border: 1px solid rgb(var(--c-accent) / 0.3);
    border-radius: 10px;
    padding: 1px 4px 1px 8px;
    font-size: 12px;
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .cal-editor-attendee-x {
    background: transparent;
    border: none;
    color: inherit;
    font: inherit;
    font-size: 11px;
    cursor: var(--cursor-pointer);
    padding: 0 2px;
  }
  .cal-editor-attendee-x:hover { color: rgb(201 58 58); }
  .cal-editor-attendee-picker summary {
    display: inline-block;
    list-style: none;
    cursor: var(--cursor-pointer);
    height: 22px;
    line-height: 20px;
    padding: 0 8px;
    font-size: 13px;
    border: 1px solid rgb(var(--c-accent) / 0.4);
    background: var(--bg-button);
    border-radius: 2px;
  }
  .cal-editor-attendee-picker summary::-webkit-details-marker { display: none; }
  .cal-editor-attendee-list {
    margin-top: 4px;
    border: 1px solid rgb(var(--c-accent) / 0.3);
    background: var(--bg-window);
    max-height: 140px;
    overflow-y: auto;
    display: flex;
    flex-direction: column;
  }
  .cal-editor-attendee-option {
    background: transparent;
    border: none;
    border-bottom: 1px solid rgb(var(--c-accent) / 0.15);
    color: inherit;
    font: inherit;
    font-size: 13px;
    padding: 4px 8px;
    text-align: left;
    cursor: var(--cursor-pointer);
  }
  .cal-editor-attendee-option:hover { background: rgb(var(--c-accent) / 0.1); }
  .cal-editor-attendee-empty {
    padding: 6px 8px;
    color: rgb(var(--c-fg) / 0.6);
    font-size: 12px;
  }
`;
