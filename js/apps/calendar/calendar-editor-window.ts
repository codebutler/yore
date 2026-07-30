// calendar-editor-window.ts — the Calendar event-editor's DOM driver. The
// toolkit view (editor-view.ts) owns the window shell + Delete/Cancel/Save
// actions; this file owns the whole event FORM (title / start+end date+time /
// all-day checkbox / category + repeats custom-selects / location / notes /
// recurrence radios+inputs / attendee chips+picker) — all controls the toolkit
// has no widget for. The logic is ported verbatim from the classic editor.js
// (makeSelect / populate / collect / recurrence / attendees). index.ts drives
// it: it builds the seed, creates the driver against the form host, and on Save
// reads driver.collect() + driver.getInvites(). DOM-typed driver: checked
// with the real `dom` lib by tsconfig.drivers.json (whose `files` list also
// exempts it from the no-DOM gate), zero `any` — the `.hostEl()` element is
// cast once at entry.

import { openContextMenu } from "../../../sdk/gui/menu.ts";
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

// The form controls, resolved once at build.
interface EditorEls {
  title: HTMLInputElement;
  startDate: HTMLInputElement;
  startTime: HTMLInputElement;
  endDate: HTMLInputElement;
  endTime: HTMLInputElement;
  allDay: HTMLInputElement;
  category: HTMLButtonElement;
  location: HTMLInputElement;
  notes: HTMLTextAreaElement;
  freq: HTMLButtonElement;
  intervalWrap: HTMLElement;
  interval: HTMLInputElement;
  intervalUnit: HTMLElement;
  rowByday: HTMLElement;
  byday: HTMLElement;
  rowRend: HTMLElement;
  rendInputs: NodeListOf<HTMLInputElement>;
  until: HTMLInputElement;
  count: HTMLInputElement;
  attendeeChips: HTMLElement;
  attendeeList: HTMLElement;
  attendeeDetails: HTMLDetailsElement;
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

const adoptedRoots = new WeakSet<Node>();
function adoptEditorSheet(hostEl: HTMLElement): void {
  const root = hostEl.getRootNode() as ShadowRoot | Document;
  if (adoptedRoots.has(root)) return;
  adoptedRoots.add(root);
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(EDITOR_CONTENT_CSS);
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
}

export function createEditorDriver(formHostEl: unknown, seedVal: unknown): EditorDriver {
  const host = formHostEl as HTMLElement;
  const seed = seedVal as EventSeed;
  adoptEditorSheet(host);
  const n = ++counter;

  const root = document.createElement("div");
  root.className = "cal-editor-body";
  root.innerHTML = EDITOR_HTML;
  host.appendChild(root);

  // The template above always contains every control — assert the lookups.
  const els: EditorEls = {
    title: root.querySelector(".cal-editor-title")!,
    startDate: root.querySelector(".cal-editor-start-date")!,
    startTime: root.querySelector(".cal-editor-start-time")!,
    endDate: root.querySelector(".cal-editor-end-date")!,
    endTime: root.querySelector(".cal-editor-end-time")!,
    allDay: root.querySelector(".cal-editor-allday")!,
    category: root.querySelector(".cal-editor-category")!,
    location: root.querySelector(".cal-editor-location")!,
    notes: root.querySelector(".cal-editor-notes")!,
    freq: root.querySelector(".cal-editor-freq")!,
    intervalWrap: root.querySelector(".cal-editor-interval-wrap")!,
    interval: root.querySelector(".cal-editor-interval")!,
    intervalUnit: root.querySelector(".cal-editor-interval-unit")!,
    rowByday: root.querySelector(".cal-editor-row-byday")!,
    byday: root.querySelector(".cal-editor-byday")!,
    rowRend: root.querySelector(".cal-editor-row-rend")!,
    rendInputs: root.querySelectorAll(
      'input[type="radio"][value="never"], input[type="radio"][value="on"], input[type="radio"][value="after"]',
    ),
    until: root.querySelector(".cal-editor-until")!,
    count: root.querySelector(".cal-editor-count")!,
    attendeeChips: root.querySelector(".cal-editor-attendee-chips")!,
    attendeeList: root.querySelector(".cal-editor-attendee-list")!,
    attendeeDetails: root.querySelector(".cal-editor-attendee-picker")!,
  };

  // Selected attendees for this edit session — pubkey → name.
  const selectedAttendees = new Map<string, string>();
  if (seed.attendees && Array.isArray(seed.attendees)) {
    for (const a of seed.attendees!) selectedAttendees.set(a.pubkey, a.name || "");
  }
  const newlyInvited = new Set<string>();

  const freqSelect = makeSelect(
    els.freq,
    [
      { value: "none", label: "Does not repeat" },
      { value: "WEEKLY", label: "Weekly" },
      { value: "MONTHLY", label: "Monthly" },
      { value: "YEARLY", label: "Yearly" },
    ],
    () => applyRecurUI(els),
  );
  const categorySelect = makeSelect(
    els.category,
    CATEGORIES.map((c) => ({ value: c.key, label: c.label, swatch: c.color })),
  );

  // Radio groups must be unique per editor instance.
  const rendName = "cal-rend-" + n;
  for (const radio of els.rendInputs) radio.name = rendName;

  populateByday(els.byday);
  populate(els, seed, freqSelect, categorySelect);
  applyAllDay(els);
  applyRecurUI(els);

  els.allDay.addEventListener("change", () => applyAllDay(els));

  populateAttendeePicker(els, selectedAttendees, newlyInvited, renderChips);
  renderChips();
  function renderChips(): void {
    els.attendeeChips.replaceChildren();
    for (const [pubkey, name] of selectedAttendees) {
      const chip = document.createElement("span");
      chip.className = "cal-editor-attendee-chip";
      chip.textContent = name || pubkey.slice(0, 12) + "…";
      const x = document.createElement("button");
      x.type = "button";
      x.className = "cal-editor-attendee-x";
      const xIcon = document.createElement("span");
      xIcon.className = "px-icon px-cancel";
      x.appendChild(xIcon);
      x.title = "Remove";
      x.addEventListener("click", () => {
        selectedAttendees.delete(pubkey);
        newlyInvited.delete(pubkey);
        renderChips();
        populateAttendeePicker(els, selectedAttendees, newlyInvited, renderChips);
      });
      chip.appendChild(x);
      els.attendeeChips.appendChild(chip);
    }
  }

  return {
    collect: () => collect(els, seed, selectedAttendees, freqSelect, categorySelect),
    getInvites: () =>
      [...newlyInvited].map((pk) => ({ pubkey: pk, name: selectedAttendees.get(pk) || "" })),
    focusTitle: () => els.title.focus(),
  };
}

// Wire a `.cal-select-btn` so it behaves like a select: clicking opens the
// project context menu; picking an item updates dataset.value + the label.
function makeSelect(
  button: HTMLButtonElement,
  options: Array<{ value: string; label: string; swatch?: string }>,
  onChange?: (value: string) => void,
): SelectHandle {
  const labelEl = button.querySelector<HTMLElement>(".cal-select-label")!;
  const swatchEl = button.querySelector<HTMLElement>(".cal-select-swatch");
  function setValue(value: string, { fireChange = false }: { fireChange?: boolean } = {}): void {
    const opt = options.find((o) => o.value === value) || options[0];
    button.dataset.value = opt.value;
    labelEl.textContent = opt.label;
    if (swatchEl) {
      if (opt.swatch) {
        swatchEl.style.background = opt.swatch;
        swatchEl.hidden = false;
      } else {
        swatchEl.hidden = true;
      }
    }
    if (fireChange && onChange) onChange(opt.value);
  }
  button.addEventListener("click", (e: MouseEvent) => {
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
  });
  setValue(options[0].value);
  return { setValue, getValue: () => button.dataset.value! };
}

function populate(
  els: EditorEls,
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
    for (const cb of els.byday.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
      yore.checked = r.byday.includes(yore.value);
    }
  } else {
    const seedDow = WEEKDAY_CODES[new Date(e.dtStart).getDay()];
    for (const cb of els.byday.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
      yore.checked = yore.value === seedDow;
    }
  }
  if (r?.until) {
    els.rowRend.querySelector<HTMLInputElement>('input[type="radio"][value="on"]')!.checked = true;
    els.until.value = toDateInput(new Date(r.until));
  } else if (r?.count) {
    els.rowRend.querySelector<HTMLInputElement>('input[type="radio"][value="after"]')!.checked =
      true;
    els.count.value = String(r.count);
  } else {
    els.rowRend.querySelector<HTMLInputElement>('input[type="radio"][value="never"]')!.checked =
      true;
  }
  if (!els.until.value) els.until.value = toDateInput(addDays(new Date(e.dtStart), 90));
}

function populateByday(host: HTMLElement): void {
  host.replaceChildren();
  for (let i = 0; i < WEEKDAY_CODES.length; i++) {
    const lbl = document.createElement("label");
    lbl.className = "cal-editor-byday-day";
    const cb = document.createElement("input");
    yore.type = "checkbox";
    yore.value = WEEKDAY_CODES[i];
    const text = document.createElement("span");
    text.textContent = WEEKDAY_SHORT[i];
    lbl.appendChild(cb);
    lbl.appendChild(text);
    host.appendChild(lbl);
  }
}

function applyAllDay(els: EditorEls): void {
  const off = els.allDay.checked;
  els.startTime.disabled = off;
  els.endTime.disabled = off;
}

function applyRecurUI(els: EditorEls): void {
  const f = els.freq.dataset.value || "none";
  const off = f === "none";
  els.intervalWrap.hidden = off;
  els.rowRend.hidden = off;
  els.rowByday.hidden = f !== "WEEKLY";
  els.intervalUnit.textContent =
    f === "WEEKLY" ? "weeks" : f === "MONTHLY" ? "months" : f === "YEARLY" ? "years" : "";
}

async function populateAttendeePicker(
  els: EditorEls,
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
    empty.className = "cal-editor-attendee-empty";
    empty.textContent = "No known peers yet. Open Buzz or send Mail first.";
    els.attendeeList.appendChild(empty);
    return;
  }
  for (const peer of peers) {
    if (selected.has(peer.pubkey)) continue;
    const row = document.createElement("button");
    row.type = "button";
    row.className = "cal-editor-attendee-option";
    const display = peer.screenName || "(unnamed)";
    row.textContent = display + "  ·  " + peer.pubkey.slice(0, 12) + "…";
    row.addEventListener("click", () => {
      selected.set(peer.pubkey, peer.screenName || "");
      newlyInvited.add(peer.pubkey);
      els.attendeeDetails.open = false;
      onChange();
      populateAttendeePicker(els, selected, newlyInvited, onChange);
    });
    els.attendeeList.appendChild(row);
  }
}

function collect(
  els: EditorEls,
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
  const recur = collectRecur(els, dtStart, freqSelect);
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

function collectRecur(els: EditorEls, dtStart: number, freqSelect: SelectHandle): RecurRule | null {
  const freq = freqSelect.getValue();
  if (freq === "none") return null;
  const interval = Math.max(1, parseInt(els.interval.value, 10) || 1);
  const rule: RecurRule = { freq, interval };
  if (freq === "WEEKLY") {
    const byday: string[] = [];
    for (const cb of els.byday.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')) {
      if (yore.checked) byday.push(yore.value);
    }
    if (byday.length) rule.byday = byday;
  } else if (freq === "MONTHLY") {
    rule.bymonthday = new Date(dtStart).getDate();
  }
  const rendChecked = [...els.rendInputs].find((r) => r.checked)?.value || "never";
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

// The editor form markup (tpl-calendar-editor minus the actions row, which the
// toolkit view owns as widgets).
const EDITOR_HTML = `
  <div class="cal-editor-row">
    <span class="cal-editor-label">Title</span>
    <input type="text" class="cal-editor-title" maxlength="120" placeholder="(no title)" />
  </div>
  <div class="cal-editor-row">
    <span class="cal-editor-label">When</span>
    <div class="cal-editor-when">
      <input type="date" class="cal-editor-start-date" />
      <input type="time" class="cal-editor-start-time" />
      <span class="cal-editor-dash">→</span>
      <input type="date" class="cal-editor-end-date" />
      <input type="time" class="cal-editor-end-time" />
    </div>
  </div>
  <div class="cal-editor-row">
    <span class="cal-editor-label"></span>
    <label class="cal-editor-checkbox">
      <input type="checkbox" class="cal-editor-allday" />
      <span>All-day</span>
    </label>
  </div>
  <div class="cal-editor-row">
    <span class="cal-editor-label">Category</span>
    <button type="button" class="cal-editor-category cal-select-btn">
      <span class="cal-select-swatch"></span>
      <span class="cal-select-label"></span>
      <span class="cal-select-caret px-icon px-chevron-down"></span>
    </button>
  </div>
  <div class="cal-editor-row">
    <span class="cal-editor-label">Location</span>
    <input type="text" class="cal-editor-location" maxlength="200" />
  </div>
  <div class="cal-editor-row">
    <span class="cal-editor-label">Invite</span>
    <div class="cal-editor-attendees">
      <div class="cal-editor-attendee-chips"></div>
      <details class="cal-editor-attendee-picker">
        <summary class="cal-btn">+ Add invitee</summary>
        <div class="cal-editor-attendee-list"></div>
      </details>
    </div>
  </div>
  <div class="cal-editor-row">
    <span class="cal-editor-label">Repeats</span>
    <div class="cal-editor-repeat">
      <button type="button" class="cal-editor-freq cal-select-btn">
        <span class="cal-select-label"></span>
        <span class="cal-select-caret px-icon px-chevron-down"></span>
      </button>
      <span class="cal-editor-interval-wrap" hidden>
        every
        <input type="number" class="cal-editor-interval" min="1" max="99" value="1" />
        <span class="cal-editor-interval-unit"></span>
      </span>
    </div>
  </div>
  <div class="cal-editor-row cal-editor-row-byday" hidden>
    <span class="cal-editor-label">On</span>
    <div class="cal-editor-byday"></div>
  </div>
  <div class="cal-editor-row cal-editor-row-rend" hidden>
    <span class="cal-editor-label">Ends</span>
    <div class="cal-editor-rend">
      <label class="cal-editor-checkbox"><input type="radio" name="rend" value="never" checked /><span>Never</span></label>
      <label class="cal-editor-checkbox"><input type="radio" name="rend" value="on" /><span>On</span>
        <input type="date" class="cal-editor-until" />
      </label>
      <label class="cal-editor-checkbox"><input type="radio" name="rend" value="after" /><span>After</span>
        <input type="number" class="cal-editor-count" min="1" max="999" value="10" />
        <span>occurrences</span>
      </label>
    </div>
  </div>
  <div class="cal-editor-row cal-editor-row-notes">
    <span class="cal-editor-label">Notes</span>
    <textarea class="cal-editor-notes" rows="5" spellcheck="false"></textarea>
  </div>
`;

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
