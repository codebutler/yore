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
// `sdk/platform/dom.ts` `HTMLElement` handle — the `.hostEl()` element arrives as a
// `Host`.

import { openContextMenu } from "../../../sdk/gui/menu.ts";
import { type Host, adoptElementWhenRooted } from "../../../sdk/platform/dom.ts";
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
  button: HTMLElement;
  label: HTMLElement;
  swatch: HTMLElement | null;
}

// The form controls, resolved once at build. `rend` is the 3-way "ends"
// radio group (never/on/after), tracked as a small object instead of a
// NodeList — we build the radios ourselves, so there's no need to re-query
// or read a `value` attribute back off them.
interface FormEls {
  title: HTMLInputElement;
  startDate: HTMLInputElement;
  startTime: HTMLInputElement;
  endDate: HTMLInputElement;
  endTime: HTMLInputElement;
  allDay: HTMLInputElement;
  category: SelectBtnEls;
  location: HTMLInputElement;
  notes: HTMLTextAreaElement;
  freq: SelectBtnEls;
  intervalWrap: HTMLElement;
  interval: HTMLInputElement;
  intervalUnit: HTMLElement;
  rowByday: HTMLElement;
  byday: HTMLElement;
  rowRend: HTMLElement;
  rend: { never: HTMLInputElement; on: HTMLInputElement; after: HTMLInputElement };
  until: HTMLInputElement;
  count: HTMLInputElement;
  attendeeChips: HTMLElement;
  attendeeList: HTMLElement;
  attendeeDetails: HTMLElement;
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

export function createEditorDriver(formHostEl: Host, seedVal: unknown): EditorDriver {
  const seed = seedVal as EventSeed;
  const n = ++counter;

  const root = document.createElement("div");
  root.classList.add("cal-editor-body");
  adoptElementWhenRooted(root, EDITOR_CONTENT_CSS);
  formHostEl.mount(root);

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

  (() => {
    const controller = new AbortController();
    els.allDay.addEventListener("change", () => applyAllDay(els), { signal: controller.signal });
    return () => controller.abort();
  })();

  populateAttendeePicker(els, selectedAttendees, newlyInvited, renderChips);
  renderChips();
  function renderChips(): void {
    els.attendeeChips.replaceChildren();
    for (const [pubkey, name] of selectedAttendees) {
      const chip = document.createElement("span");
      chip.classList.add("cal-editor-attendee-chip");
      chip.textContent = name || pubkey.slice(0, 12) + "…";
      const x = document.createElement("button");
      x.setAttribute("type", "button");
      x.classList.add("cal-editor-attendee-x");
      const xIcon = document.createElement("span");
      xIcon.classList.add("px-icon");
      xIcon.classList.add("px-cancel");
      x.append(xIcon);
      x.setAttribute("title", "Remove");
      (() => {
        const controller = new AbortController();
        x.addEventListener(
          "click",
          () => {
            selectedAttendees.delete(pubkey);
            newlyInvited.delete(pubkey);
            renderChips();
            populateAttendeePicker(els, selectedAttendees, newlyInvited, renderChips);
          },
          { signal: controller.signal },
        );
        return () => controller.abort();
      })();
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
// built directly with `HTMLElement` instead of an innerHTML template + querySelector) ──

function labeledRow(
  labelText: string,
  extraClass?: string,
): { row: HTMLElement; label: HTMLElement } {
  const row = document.createElement("div");
  row.classList.add("cal-editor-row");
  if (extraClass) row.classList.add(extraClass);
  const label = document.createElement("span");
  label.classList.add("cal-editor-label");
  label.textContent = labelText;
  row.append(label);
  return { row, label };
}

function buildSelectBtn(cls: string, withSwatch: boolean): SelectBtnEls {
  const button = document.createElement("button");
  button.setAttribute("type", "button");
  button.classList.add(cls);
  button.classList.add("cal-select-btn");
  let swatch: HTMLElement | null = null;
  if (withSwatch) {
    swatch = document.createElement("span");
    swatch.classList.add("cal-select-swatch");
    button.append(swatch);
  }
  const label = document.createElement("span");
  label.classList.add("cal-select-label");
  button.append(label);
  const caret = document.createElement("span");
  caret.classList.add("cal-select-caret");
  caret.classList.add("px-icon");
  caret.classList.add("px-chevron-down");
  button.append(caret);
  return { button, label, swatch };
}

function buildByday(): { host: HTMLElement; boxes: HTMLInputElement[] } {
  const host = document.createElement("div");
  host.classList.add("cal-editor-byday");
  const boxes: HTMLInputElement[] = [];
  for (let i = 0; i < WEEKDAY_CODES.length; i++) {
    const lbl = document.createElement("label");
    lbl.classList.add("cal-editor-byday-day");
    const cb = document.createElement("input");
    cb.setAttribute("type", "checkbox");
    cb.setAttribute("value", WEEKDAY_CODES[i]);
    const text = document.createElement("span");
    text.textContent = WEEKDAY_SHORT[i];
    lbl.append(cb);
    lbl.append(text);
    host.append(lbl);
    boxes.push(cb);
  }
  return { host, boxes };
}

function buildForm(root: HTMLElement, n: number): { els: FormEls; bydayBoxes: HTMLInputElement[] } {
  // Title
  const { row: titleRow } = labeledRow("Title");
  const title = document.createElement("input");
  title.setAttribute("type", "text");
  title.classList.add("cal-editor-title");
  title.setAttribute("maxlength", "120");
  title.setAttribute("placeholder", "(no title)");
  titleRow.append(title);
  root.append(titleRow);

  // When
  const { row: whenRow } = labeledRow("When");
  const whenWrap = document.createElement("div");
  whenWrap.classList.add("cal-editor-when");
  const startDate = document.createElement("input");
  startDate.setAttribute("type", "date");
  startDate.classList.add("cal-editor-start-date");
  const startTime = document.createElement("input");
  startTime.setAttribute("type", "time");
  startTime.classList.add("cal-editor-start-time");
  const dash = document.createElement("span");
  dash.classList.add("cal-editor-dash");
  dash.textContent = "→";
  const endDate = document.createElement("input");
  endDate.setAttribute("type", "date");
  endDate.classList.add("cal-editor-end-date");
  const endTime = document.createElement("input");
  endTime.setAttribute("type", "time");
  endTime.classList.add("cal-editor-end-time");
  whenWrap.append(startDate);
  whenWrap.append(startTime);
  whenWrap.append(dash);
  whenWrap.append(endDate);
  whenWrap.append(endTime);
  whenRow.append(whenWrap);
  root.append(whenRow);

  // All-day
  const { row: allDayRow } = labeledRow("");
  const allDayLabel = document.createElement("label");
  allDayLabel.classList.add("cal-editor-checkbox");
  const allDay = document.createElement("input");
  allDay.setAttribute("type", "checkbox");
  allDay.classList.add("cal-editor-allday");
  const allDaySpan = document.createElement("span");
  allDaySpan.textContent = "All-day";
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
  const location = document.createElement("input");
  location.setAttribute("type", "text");
  location.classList.add("cal-editor-location");
  location.setAttribute("maxlength", "200");
  locationRow.append(location);
  root.append(locationRow);

  // Invite
  const { row: inviteRow } = labeledRow("Invite");
  const attendeesWrap = document.createElement("div");
  attendeesWrap.classList.add("cal-editor-attendees");
  const attendeeChips = document.createElement("div");
  attendeeChips.classList.add("cal-editor-attendee-chips");
  const attendeeDetails = document.createElement("details");
  attendeeDetails.classList.add("cal-editor-attendee-picker");
  const attendeeSummary = document.createElement("summary");
  attendeeSummary.classList.add("cal-btn");
  attendeeSummary.textContent = "+ Add invitee";
  const attendeeList = document.createElement("div");
  attendeeList.classList.add("cal-editor-attendee-list");
  attendeeDetails.append(attendeeSummary);
  attendeeDetails.append(attendeeList);
  attendeesWrap.append(attendeeChips);
  attendeesWrap.append(attendeeDetails);
  inviteRow.append(attendeesWrap);
  root.append(inviteRow);

  // Repeats
  const { row: repeatsRow } = labeledRow("Repeats");
  const repeatWrap = document.createElement("div");
  repeatWrap.classList.add("cal-editor-repeat");
  const freq = buildSelectBtn("cal-editor-freq", false);
  const intervalWrap = document.createElement("span");
  intervalWrap.classList.add("cal-editor-interval-wrap");
  intervalWrap.hidden = true;
  const everyLabel = document.createElement("span");
  everyLabel.textContent = "every ";
  const interval = document.createElement("input");
  interval.setAttribute("type", "number");
  interval.classList.add("cal-editor-interval");
  interval.setAttribute("min", "1");
  interval.setAttribute("max", "99");
  interval.value = "1";
  const intervalUnit = document.createElement("span");
  intervalUnit.classList.add("cal-editor-interval-unit");
  intervalWrap.append(everyLabel);
  intervalWrap.append(interval);
  intervalWrap.append(intervalUnit);
  repeatWrap.append(freq.button);
  repeatWrap.append(intervalWrap);
  repeatsRow.append(repeatWrap);
  root.append(repeatsRow);

  // On (byday)
  const { row: rowByday } = labeledRow("On", "cal-editor-row-byday");
  rowByday.hidden = true;
  const { host: byday, boxes: bydayBoxes } = buildByday();
  rowByday.append(byday);
  root.append(rowByday);

  // Ends
  const { row: rowRend } = labeledRow("Ends", "cal-editor-row-rend");
  rowRend.hidden = true;
  const rendWrap = document.createElement("div");
  rendWrap.classList.add("cal-editor-rend");
  const rendName = "cal-rend-" + n;

  const neverLabel = document.createElement("label");
  neverLabel.classList.add("cal-editor-checkbox");
  const rendNever = document.createElement("input");
  rendNever.setAttribute("type", "radio");
  rendNever.setAttribute("name", rendName);
  rendNever.setAttribute("value", "never");
  rendNever.checked = true;
  const neverText = document.createElement("span");
  neverText.textContent = "Never";
  neverLabel.append(rendNever);
  neverLabel.append(neverText);

  const onLabel = document.createElement("label");
  onLabel.classList.add("cal-editor-checkbox");
  const rendOn = document.createElement("input");
  rendOn.setAttribute("type", "radio");
  rendOn.setAttribute("name", rendName);
  rendOn.setAttribute("value", "on");
  const onText = document.createElement("span");
  onText.textContent = "On";
  const until = document.createElement("input");
  until.setAttribute("type", "date");
  until.classList.add("cal-editor-until");
  onLabel.append(rendOn);
  onLabel.append(onText);
  onLabel.append(until);

  const afterLabel = document.createElement("label");
  afterLabel.classList.add("cal-editor-checkbox");
  const rendAfter = document.createElement("input");
  rendAfter.setAttribute("type", "radio");
  rendAfter.setAttribute("name", rendName);
  rendAfter.setAttribute("value", "after");
  const afterText = document.createElement("span");
  afterText.textContent = "After";
  const count = document.createElement("input");
  count.setAttribute("type", "number");
  count.classList.add("cal-editor-count");
  count.setAttribute("min", "1");
  count.setAttribute("max", "999");
  count.value = "10";
  const occurrencesText = document.createElement("span");
  occurrencesText.textContent = "occurrences";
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
  const notes = document.createElement("textarea");
  notes.classList.add("cal-editor-notes");
  notes.setAttribute("rows", "5");
  notes.setAttribute("spellcheck", "false");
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
  button: HTMLElement,
  labelEl: HTMLElement,
  swatchEl: HTMLElement | null,
  options: Array<{ value: string; label: string; swatch?: string }>,
  onChange?: (value: string) => void,
): SelectHandle {
  function setValue(value: string, { fireChange = false }: { fireChange?: boolean } = {}): void {
    const opt = options.find((o) => o.value === value) || options[0];
    button.dataset["value"] = opt.value;
    labelEl.textContent = opt.label;
    if (swatchEl) {
      if (opt.swatch) {
        swatchEl.style.setProperty("background", opt.swatch);
        swatchEl.hidden = false;
      } else {
        swatchEl.hidden = true;
      }
    }
    if (fireChange && onChange) onChange(opt.value);
  }
  (() => {
    const controller = new AbortController();
    button.addEventListener(
      "click",
      (e) => {
        e.preventDefault();
        const rect = button.getBoundingClientRect();
        openContextMenu(
          rect.left,
          rect.bottom + 2,
          options.map((opt) => ({
            label: opt.label,
            action: () => setValue(opt.value, { fireChange: true }),
          })),
        );
      },
      { signal: controller.signal },
    );
    return () => controller.abort();
  })();
  setValue(options[0].value);
  return { setValue, getValue: () => button.dataset["value"]! };
}

function populate(
  els: FormEls,
  bydayBoxes: HTMLInputElement[],
  e: EventSeed,
  freqSelect: SelectHandle,
  categorySelect: SelectHandle,
): void {
  els.title.value = e.title || "";
  els.location.value = e.location || "";
  els.notes.value = e.notes || "";
  categorySelect.setValue(e.category || "personal");
  els.allDay.checked = !!e.allDay;
  const start = new Date(e.dtStart);
  const endRaw = new Date(e.dtEnd);
  const endDisplay = e.allDay ? addDays(endRaw, -1) : endRaw;
  els.startDate.value = toDateInput(start);
  els.startTime.value = toTimeInput(start);
  els.endDate.value = toDateInput(endDisplay);
  els.endTime.value = toTimeInput(endRaw);

  const r = e.recur || null;
  freqSelect.setValue(r?.freq || "none");
  els.interval.value = String(r?.interval || 1);
  if (r?.byday) {
    for (let i = 0; i < WEEKDAY_CODES.length; i++) {
      bydayBoxes[i].checked = r.byday.includes(WEEKDAY_CODES[i]);
    }
  } else {
    const seedDow = WEEKDAY_CODES[new Date(e.dtStart).getDay()];
    for (let i = 0; i < WEEKDAY_CODES.length; i++) {
      bydayBoxes[i].checked = WEEKDAY_CODES[i] === seedDow;
    }
  }
  if (r?.until) {
    els.rend.on.checked = true;
    els.until.value = toDateInput(new Date(r.until));
  } else if (r?.count) {
    els.rend.after.checked = true;
    els.count.value = String(r.count);
  } else {
    els.rend.never.checked = true;
  }
  if (!els.until.value) els.until.value = toDateInput(addDays(new Date(e.dtStart), 90));
}

function applyAllDay(els: FormEls): void {
  const off = els.allDay.checked;
  els.startTime.disabled = off;
  els.endTime.disabled = off;
}

function applyRecurUI(els: FormEls): void {
  const f = els.freq.button.dataset["value"] || "none";
  const off = f === "none";
  els.intervalWrap.hidden = off;
  els.rowRend.hidden = off;
  els.rowByday.hidden = f !== "WEEKLY";
  els.intervalUnit.textContent =
    f === "WEEKLY" ? "weeks" : f === "MONTHLY" ? "months" : f === "YEARLY" ? "years" : "";
}

async function populateAttendeePicker(
  els: FormEls,
  selected: Map<string, string>,
  newlyInvited: Set<string>,
  onChange: () => void,
): Promise<void> {
  els.attendeeList.replaceChildren();
  let peers: Array<{ pubkey: string; screenName?: string; lastSeen?: number }> = [];
  try {
    const { getKnownPeers } = await import("../../mail/net.ts");
    peers = getKnownPeers().sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  } catch (e) {
    console.warn("[calendar] could not load peer roster:", e);
  }
  if (peers.length === 0) {
    const empty = document.createElement("div");
    empty.classList.add("cal-editor-attendee-empty");
    empty.textContent = "No known peers yet. Open Buzz or send Mail first.";
    els.attendeeList.append(empty);
    return;
  }
  for (const peer of peers) {
    if (selected.has(peer.pubkey)) continue;
    const row = document.createElement("button");
    row.setAttribute("type", "button");
    row.classList.add("cal-editor-attendee-option");
    const display = peer.screenName || "(unnamed)";
    row.textContent = display + "  ·  " + peer.pubkey.slice(0, 12) + "…";
    (() => {
      const controller = new AbortController();
      row.addEventListener(
        "click",
        () => {
          selected.set(peer.pubkey, peer.screenName || "");
          newlyInvited.add(peer.pubkey);
          els.attendeeDetails.removeAttribute("open");
          onChange();
          void populateAttendeePicker(els, selected, newlyInvited, onChange);
        },
        { signal: controller.signal },
      );
      return () => controller.abort();
    })();
    els.attendeeList.append(row);
  }
}

function collect(
  els: FormEls,
  bydayBoxes: HTMLInputElement[],
  seed: EventSeed,
  selectedAttendees: Map<string, string>,
  freqSelect: SelectHandle,
  categorySelect: SelectHandle,
): Record<string, unknown> {
  const allDay = els.allDay.checked;
  const sd = parseDateInput(els.startDate.value) || startOfDay(new Date(seed.dtStart));
  const ed = parseDateInput(els.endDate.value) || sd;
  let dtStart: number, dtEnd: number;
  if (allDay) {
    dtStart = startOfDay(sd).getTime();
    dtEnd = startOfDay(addDays(ed, 1)).getTime();
  } else {
    const [sh, sm] = parseTimeInput(els.startTime.value);
    const [eh, em] = parseTimeInput(els.endTime.value);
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
    title: els.title.value.trim(),
    location: els.location.value.trim(),
    notes: els.notes.value,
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
  bydayBoxes: HTMLInputElement[],
  dtStart: number,
  freqSelect: SelectHandle,
): RecurRule | null {
  const freq = freqSelect.getValue();
  if (freq === "none") return null;
  const interval = Math.max(1, parseInt(els.interval.value, 10) || 1);
  const rule: RecurRule = { freq, interval };
  if (freq === "WEEKLY") {
    const byday: string[] = [];
    for (let i = 0; i < WEEKDAY_CODES.length; i++) {
      if (bydayBoxes[i].checked) byday.push(WEEKDAY_CODES[i]);
    }
    if (byday.length) rule.byday = byday;
  } else if (freq === "MONTHLY") {
    rule.bymonthday = new Date(dtStart).getDate();
  }
  const rendChecked = els.rend.on.checked ? "on" : els.rend.after.checked ? "after" : "never";
  if (rendChecked === "on") {
    const until = parseDateInput(els.until.value);
    if (until) {
      until.setHours(23, 59, 59, 999);
      rule.until = until.getTime();
    }
  } else if (rendChecked === "after") {
    const nn = Math.max(1, parseInt(els.count.value, 10) || 1);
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
