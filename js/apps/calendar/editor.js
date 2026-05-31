// Event editor — opens a utility cb-window per call (multiple events
// can be edited concurrently, same pattern as Mail's compose drafts).
//
// When the user clicks a chip from a view, the view passes the
// *instance* (post-expansion). For recurring events we always edit the
// parent series; delete prompts for "this instance vs entire series"
// because skipping a single occurrence (via exdate) is the common case
// recurring users want.
//
// Phase 2: the editor body builds its DOM imperatively inline (no
// template.html, no stylesheet). Element refs are captured directly
// into the `els` bag as the tree is built — no className-based
// querySelector dance.

import { mountWindow } from "../../app-mount.js";
import { isMobile } from "../../mobile.js";
import { showWindowGroup, closeWindow } from "../../window-actions.js";
import { confirmDialog } from "../../dialog.js";
import { openContextMenu } from "../../context-menu.js";
import {
  parseDateInput,
  parseTimeInput,
  toDateInput,
  toTimeInput,
  startOfDay,
  addDays,
  WEEKDAY_CODES,
  WEEKDAY_SHORT,
} from "./util/date.js";
import { CATEGORIES } from "./categories.js";
import { createEvent, updateEvent, deleteEvent, getEvent } from "./store.js";
import { sendInvite } from "./invites.js";
import { now } from "../../time.js";
import { applyIconMaskStyle } from "../../lib/pc-ui-recipes/icon.js";

let counter = 0;

// ── Style atoms ─────────────────────────────────────────────────────
const BODY_STYLE = {
  width: "100%",
  height: "100%",
  minWidth: 0,
  minHeight: 0,
  boxSizing: "border-box",
  display: "flex",
  flexDirection: "column",
  background: "var(--bg-window)",
  color: "rgb(var(--c-fg))",
  fontFamily: "'VT323', monospace",
  padding: "10px",
  gap: "8px",
  overflowY: "auto",
};
const ROW_STYLE = {
  display: "flex",
  alignItems: "center",
  gap: "8px",
  fontSize: "14px",
};
const ROW_NOTES_OVERRIDE = {
  alignItems: "flex-start",
  flex: "1 1 auto",
  minHeight: 0,
};
const LABEL_STYLE = {
  flex: "0 0 70px",
  color: "rgb(var(--c-fg) / 0.7)",
  fontSize: "13px",
  textAlign: "right",
};
const TEXT_INPUT_STYLE = { flex: "1 1 auto", minWidth: 0 };
const NOTES_STYLE = {
  flex: "1 1 auto",
  width: "100%",
  resize: "vertical",
  minHeight: "60px",
  minWidth: 0,
};
const WHEN_WRAP_STYLE = {
  display: "flex",
  gap: "4px",
  alignItems: "center",
  flexWrap: "wrap",
  flex: "1 1 auto",
};
const DATE_INPUT_STYLE = { flex: "0 1 120px" };
const TIME_INPUT_STYLE = { flex: "0 1 90px" };
const DASH_STYLE = { color: "rgb(var(--c-fg) / 0.5)" };
const CHECKBOX_LABEL_STYLE = {
  display: "inline-flex",
  alignItems: "center",
  gap: "4px",
  fontSize: "13px",
  cursor: "var(--cursor-pointer)",
};
// `select-btn` look — mirrors Mail's compose To picker.
const SELECT_BTN_STYLE = {
  display: "inline-flex",
  alignItems: "center",
  gap: "6px",
  flex: "1 1 auto",
  minWidth: 0,
  textAlign: "left",
  background: "var(--bg-input)",
  padding: "4px 6px",
  cursor: "var(--cursor-pointer)",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
};
const SELECT_LABEL_STYLE = {
  flex: "1 1 auto",
  overflow: "hidden",
  textOverflow: "ellipsis",
  whiteSpace: "nowrap",
};
const SELECT_CARET_STYLE = {
  flex: "0 0 auto",
  color: "rgb(var(--c-fg) / 0.55)",
  fontSize: "11px",
};
const SELECT_SWATCH_STYLE = {
  flex: "0 0 auto",
  width: "10px",
  height: "10px",
  borderRadius: "2px",
};
const ATTENDEES_WRAP_STYLE = {
  flex: "1 1 auto",
  display: "flex",
  flexDirection: "column",
  gap: "4px",
  minWidth: 0,
};
const ATTENDEE_CHIPS_STYLE = { display: "flex", flexWrap: "wrap", gap: "4px" };
const ATTENDEE_CHIP_STYLE = {
  background: "rgb(var(--c-accent) / 0.18)",
  border: "1px solid rgb(var(--c-accent) / 0.3)",
  borderRadius: "10px",
  padding: "1px 4px 1px 8px",
  fontSize: "12px",
  display: "inline-flex",
  alignItems: "center",
  gap: "4px",
};
const ATTENDEE_X_STYLE = {
  background: "transparent",
  border: "none",
  color: "inherit",
  font: "inherit",
  fontSize: "11px",
  cursor: "var(--cursor-pointer)",
  padding: "0 2px",
};
const ATTENDEE_LIST_STYLE = {
  marginTop: "4px",
  border: "1px solid rgb(var(--c-accent) / 0.3)",
  background: "var(--bg-window)",
  maxHeight: "140px",
  overflowY: "auto",
  display: "flex",
  flexDirection: "column",
};
const ATTENDEE_OPTION_STYLE = {
  background: "transparent",
  border: "none",
  borderBottom: "1px solid rgb(var(--c-accent) / 0.15)",
  color: "inherit",
  font: "inherit",
  fontSize: "13px",
  padding: "4px 8px",
  textAlign: "left",
  cursor: "var(--cursor-pointer)",
};
const ATTENDEE_EMPTY_STYLE = {
  padding: "6px 8px",
  color: "rgb(var(--c-fg) / 0.6)",
  fontSize: "12px",
};
const ATTENDEE_SUMMARY_STYLE = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  listStyle: "none",
  cursor: "var(--cursor-pointer)",
  height: "22px",
  lineHeight: "20px",
  padding: "0 8px",
  fontSize: "13px",
  borderRadius: "2px",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  background: "var(--bg-button)",
  color: "rgb(var(--c-fg) / 0.9)",
};
const REPEAT_WRAP_STYLE = {
  display: "flex",
  alignItems: "center",
  gap: "6px",
  flexWrap: "wrap",
  flex: "1 1 auto",
};
const INTERVAL_WRAP_STYLE = {
  display: "inline-flex",
  alignItems: "center",
  gap: "4px",
  fontSize: "13px",
};
const INTERVAL_INPUT_STYLE = { width: "50px" };
const BYDAY_WRAP_STYLE = { display: "inline-flex", gap: "4px", flexWrap: "wrap" };
const BYDAY_LABEL_STYLE = {
  display: "inline-flex",
  alignItems: "center",
  gap: "2px",
  fontSize: "12px",
  padding: "1px 4px",
  border: "1px solid rgb(var(--c-accent) / 0.3)",
  borderRadius: "2px",
  cursor: "var(--cursor-pointer)",
};
const REND_WRAP_STYLE = {
  display: "flex",
  alignItems: "center",
  gap: "10px",
  flexWrap: "wrap",
  flex: "1 1 auto",
  fontSize: "12px",
};
const UNTIL_INPUT_STYLE = { width: "130px" };
const COUNT_INPUT_STYLE = { width: "50px" };
const CATEGORY_BTN_OVERRIDE = { flex: "0 1 auto", minWidth: "140px" };
const ACTIONS_STYLE = {
  display: "flex",
  gap: "4px",
  alignItems: "center",
  paddingTop: "6px",
  borderTop: "1px solid rgb(var(--c-accent) / 0.3)",
  position: "sticky",
  bottom: "-10px",
  marginBottom: "-10px",
  marginLeft: "-10px",
  marginRight: "-10px",
  paddingBottom: "10px",
  paddingLeft: "10px",
  paddingRight: "10px",
  background: "var(--bg-window)",
};
const ACTION_BTN_STYLE = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  height: "22px",
  padding: "0 8px",
  fontSize: "14px",
  lineHeight: 1,
  borderRadius: "2px",
  border: "1px solid rgb(var(--c-accent) / 0.4)",
  background: "var(--bg-button)",
  color: "rgb(var(--c-fg) / 0.9)",
  cursor: "var(--cursor-pointer)",
};
const DELETE_BTN_OVERRIDE = {
  background: "rgb(201 58 58 / 0.18)",
  borderColor: "rgb(201 58 58 / 0.5)",
};
const SPACER_STYLE = { flex: "1 1 auto" };

function applyStyle(el, style) {
  for (const [k, v] of Object.entries(style)) {
    el.style.setProperty(camelToKebab(k), String(v));
  }
}
function camelToKebab(s) {
  return s.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
}

function createLabeled(label) {
  const span = document.createElement("span");
  applyStyle(span, LABEL_STYLE);
  span.textContent = label;
  return span;
}
function createRow(extraStyle) {
  const row = document.createElement("div");
  applyStyle(row, ROW_STYLE);
  if (extraStyle) applyStyle(row, extraStyle);
  return row;
}

// Build the editor body imperatively, returning the body root + an
// `els` bag of named refs the rest of the editor needs.
function buildEditorBody() {
  const els = {};

  const body = document.createElement("div");
  applyStyle(body, BODY_STYLE);

  // Title row
  {
    const row = createRow();
    row.appendChild(createLabeled("Title"));
    const title = document.createElement("input");
    title.type = "text";
    title.maxLength = 120;
    title.placeholder = "(no title)";
    applyStyle(title, TEXT_INPUT_STYLE);
    els.title = title;
    row.appendChild(title);
    body.appendChild(row);
  }

  // When row
  {
    const row = createRow();
    row.appendChild(createLabeled("When"));
    const when = document.createElement("div");
    applyStyle(when, WHEN_WRAP_STYLE);
    const sd = document.createElement("input");
    sd.type = "date";
    applyStyle(sd, DATE_INPUT_STYLE);
    els.startDate = sd;
    const st = document.createElement("input");
    st.type = "time";
    applyStyle(st, TIME_INPUT_STYLE);
    els.startTime = st;
    const dash = document.createElement("span");
    applyStyle(dash, DASH_STYLE);
    dash.textContent = "→";
    const ed = document.createElement("input");
    ed.type = "date";
    applyStyle(ed, DATE_INPUT_STYLE);
    els.endDate = ed;
    const et = document.createElement("input");
    et.type = "time";
    applyStyle(et, TIME_INPUT_STYLE);
    els.endTime = et;
    when.append(sd, st, dash, ed, et);
    row.appendChild(when);
    body.appendChild(row);
  }

  // All-day row
  {
    const row = createRow();
    row.appendChild(createLabeled(""));
    const lbl = document.createElement("label");
    applyStyle(lbl, CHECKBOX_LABEL_STYLE);
    const cb = document.createElement("input");
    cb.type = "checkbox";
    els.allDay = cb;
    const txt = document.createElement("span");
    txt.textContent = "All-day";
    lbl.append(cb, txt);
    row.appendChild(lbl);
    body.appendChild(row);
  }

  // Category row
  {
    const row = createRow();
    row.appendChild(createLabeled("Category"));
    const btn = document.createElement("button");
    btn.type = "button";
    applyStyle(btn, SELECT_BTN_STYLE);
    applyStyle(btn, CATEGORY_BTN_OVERRIDE);
    const swatch = document.createElement("span");
    applyStyle(swatch, SELECT_SWATCH_STYLE);
    swatch.dataset.role = "select-swatch";
    const label = document.createElement("span");
    applyStyle(label, SELECT_LABEL_STYLE);
    label.dataset.role = "select-label";
    const caret = document.createElement("span");
    applyStyle(caret, SELECT_CARET_STYLE);
    applyIconMaskStyle(caret, "chevron-down");
    btn.append(swatch, label, caret);
    els.category = btn;
    row.appendChild(btn);
    body.appendChild(row);
  }

  // Location row
  {
    const row = createRow();
    row.appendChild(createLabeled("Location"));
    const loc = document.createElement("input");
    loc.type = "text";
    loc.maxLength = 200;
    applyStyle(loc, TEXT_INPUT_STYLE);
    els.location = loc;
    row.appendChild(loc);
    body.appendChild(row);
  }

  // Invite row
  {
    const row = createRow();
    row.appendChild(createLabeled("Invite"));
    const wrap = document.createElement("div");
    applyStyle(wrap, ATTENDEES_WRAP_STYLE);
    const chips = document.createElement("div");
    applyStyle(chips, ATTENDEE_CHIPS_STYLE);
    els.attendeeChips = chips;
    const details = document.createElement("details");
    const summary = document.createElement("summary");
    applyStyle(summary, ATTENDEE_SUMMARY_STYLE);
    summary.textContent = "+ Add buddy";
    const list = document.createElement("div");
    applyStyle(list, ATTENDEE_LIST_STYLE);
    els.attendeeList = list;
    details.append(summary, list);
    els.attendeeDetails = details;
    wrap.append(chips, details);
    row.appendChild(wrap);
    body.appendChild(row);
  }

  // Repeats row
  {
    const row = createRow();
    row.appendChild(createLabeled("Repeats"));
    const repeat = document.createElement("div");
    applyStyle(repeat, REPEAT_WRAP_STYLE);

    const freq = document.createElement("button");
    freq.type = "button";
    applyStyle(freq, SELECT_BTN_STYLE);
    const freqLabel = document.createElement("span");
    applyStyle(freqLabel, SELECT_LABEL_STYLE);
    freqLabel.dataset.role = "select-label";
    const freqCaret = document.createElement("span");
    applyStyle(freqCaret, SELECT_CARET_STYLE);
    applyIconMaskStyle(freqCaret, "chevron-down");
    freq.append(freqLabel, freqCaret);
    els.freq = freq;

    const intervalWrap = document.createElement("span");
    applyStyle(intervalWrap, INTERVAL_WRAP_STYLE);
    intervalWrap.hidden = true;
    intervalWrap.append(document.createTextNode("every "));
    const interval = document.createElement("input");
    interval.type = "number";
    interval.min = "1";
    interval.max = "99";
    interval.value = "1";
    applyStyle(interval, INTERVAL_INPUT_STYLE);
    els.interval = interval;
    const intervalUnit = document.createElement("span");
    els.intervalUnit = intervalUnit;
    intervalWrap.append(interval, intervalUnit);
    els.intervalWrap = intervalWrap;

    repeat.append(freq, intervalWrap);
    row.appendChild(repeat);
    body.appendChild(row);
  }

  // ByDay row (hidden unless WEEKLY)
  {
    const row = createRow();
    row.hidden = true;
    els.rowByday = row;
    row.appendChild(createLabeled("On"));
    const byday = document.createElement("div");
    applyStyle(byday, BYDAY_WRAP_STYLE);
    els.byday = byday;
    row.appendChild(byday);
    body.appendChild(row);
  }

  // Repeat-end row (hidden unless freq != none)
  {
    const row = createRow();
    row.hidden = true;
    els.rowRend = row;
    row.appendChild(createLabeled("Ends"));
    const rend = document.createElement("div");
    applyStyle(rend, REND_WRAP_STYLE);
    const rendInputs = [];

    const mkRendOpt = (value, text, extras) => {
      const lbl = document.createElement("label");
      applyStyle(lbl, CHECKBOX_LABEL_STYLE);
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "rend";
      radio.value = value;
      if (value === "never") radio.checked = true;
      rendInputs.push(radio);
      const span = document.createElement("span");
      span.textContent = text;
      lbl.append(radio, span);
      if (extras) for (const x of extras) lbl.append(x);
      return lbl;
    };

    rend.append(mkRendOpt("never", "Never"));

    const until = document.createElement("input");
    until.type = "date";
    applyStyle(until, UNTIL_INPUT_STYLE);
    els.until = until;
    rend.append(mkRendOpt("on", "On", [until]));

    const count = document.createElement("input");
    count.type = "number";
    count.min = "1";
    count.max = "999";
    count.value = "10";
    applyStyle(count, COUNT_INPUT_STYLE);
    els.count = count;
    const occurrences = document.createElement("span");
    occurrences.textContent = "occurrences";
    rend.append(mkRendOpt("after", "After", [count, occurrences]));

    els.rendInputs = rendInputs;
    row.appendChild(rend);
    body.appendChild(row);
  }

  // Notes row (stretches)
  {
    const row = createRow(ROW_NOTES_OVERRIDE);
    row.appendChild(createLabeled("Notes"));
    const notes = document.createElement("textarea");
    notes.rows = 5;
    notes.spellcheck = false;
    applyStyle(notes, NOTES_STYLE);
    els.notes = notes;
    row.appendChild(notes);
    body.appendChild(row);
  }

  // Actions row
  {
    const actions = document.createElement("div");
    applyStyle(actions, ACTIONS_STYLE);
    const del = document.createElement("button");
    applyStyle(del, ACTION_BTN_STYLE);
    applyStyle(del, DELETE_BTN_OVERRIDE);
    del.type = "button";
    del.title = "Delete";
    del.textContent = "Delete";
    els.delete = del;
    const spacer = document.createElement("span");
    applyStyle(spacer, SPACER_STYLE);
    const cancel = document.createElement("button");
    applyStyle(cancel, ACTION_BTN_STYLE);
    cancel.type = "button";
    cancel.textContent = "Cancel";
    els.cancel = cancel;
    const save = document.createElement("button");
    applyStyle(save, ACTION_BTN_STYLE);
    save.type = "button";
    save.textContent = "Save";
    els.save = save;
    actions.append(del, spacer, cancel, save);
    body.appendChild(actions);
  }

  return { body, els };
}

// open({ event?, defaultDate? }) — event omitted = new event flow.
// defaultDate (Date) is used to pre-fill the date picker on a new event,
// usually from a click in the month grid.
export async function open(opts) {
  const { event, defaultDate } = opts || {};
  const isNew = !event;
  // If we were passed an expanded instance, resolve back to the parent
  // record. Saves on the editor mutate the parent series.
  const parent = event ? getEvent(event.parentId || event.id) || event : null;
  const seed = parent || newEventSeed(defaultDate);
  const isRecurring = !!seed.recur;
  const instanceOriginalStart = event?.originalStart;

  // Build the body upfront so the els bag is ready before the
  // mountWindow's body callback returns. The body callback returns the
  // root, and we capture els via closure.
  const { body, els } = buildEditorBody();

  const winTitle = "calendar-editor:" + ++counter + ":" + (seed.id || "new");
  const win = await mountWindow({
    app: "calendar",
    title: winTitle,
    label: isNew ? "NEW EVENT" : "EDIT EVENT",
    utility: true,
    minimized: true,
    noMaximize: true,
    minWidth: 460,
    minHeight: 420,
    isolated: true,
    body: () => body,
  });
  if (!isMobile()) {
    win.style.width = "520px";
    win.style.height = "620px";
  } else {
    // On mobile let the utility window claim the viewport's working area
    // (centered by app-mount). 520px would clip off a phone's narrow side.
    win.style.width = "min(96vw, 520px)";
    win.style.height = "min(92vh, 620px)";
  }

  // Selected attendees for this edit session — pubkey → name. Mutating
  // this Map and re-rendering chips is cheaper than rebuilding from
  // form state on every change.
  const selectedAttendees = new Map();
  if (seed.attendees && Array.isArray(seed.attendees)) {
    for (const a of seed.attendees) selectedAttendees.set(a.pubkey, a.name || "");
  }
  // Newly-added (not yet persisted) attendees, used to decide who to
  // send invites to on Save.
  const newlyInvited = new Set();

  // Custom-popup selects (Repeats + Category). Mirror the pattern Mail
  // uses for compose's To picker: a button with a label + caret that
  // opens the project-wide context menu. Value lives on the button's
  // dataset so collect() can read it back uniformly.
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
    CATEGORIES.map((c) => ({
      value: c.key,
      label: c.label,
      swatch: c.color,
    })),
  );

  // Radio groups must be unique per editor instance, otherwise opening
  // a second editor window cross-checks the first window's radios.
  const rendName = "cal-rend-" + counter;
  for (const radio of els.rendInputs) radio.name = rendName;

  // ESC closes the editor (without saving). cb-window auto-pushes this
  // handler onto its broker stack when the window is active.
  win.setKeyHandler((e) => {
    if (e.key === "Escape") {
      closeWindow(win);
      return true;
    }
    return false;
  });

  populateByday(els.byday);
  populate(els, seed, freqSelect, categorySelect);
  applyAllDay(els);
  applyRecurUI(els);

  els.allDay.addEventListener("change", () => applyAllDay(els));
  els.cancel.addEventListener("click", () => closeWindow(win));

  populateAttendeePicker(els, selectedAttendees, newlyInvited, renderChips);
  renderChips();
  function renderChips() {
    els.attendeeChips.replaceChildren();
    for (const [pubkey, name] of selectedAttendees) {
      const chip = document.createElement("span");
      applyStyle(chip, ATTENDEE_CHIP_STYLE);
      chip.textContent = name || pubkey.slice(0, 12) + "…";
      const x = document.createElement("button");
      x.type = "button";
      applyStyle(x, ATTENDEE_X_STYLE);
      const xIcon = document.createElement("span");
      applyIconMaskStyle(xIcon, "cancel");
      x.appendChild(xIcon);
      x.title = "Remove";
      x.addEventListener("mouseenter", () => {
        x.style.color = "rgb(201 58 58)";
      });
      x.addEventListener("mouseleave", () => {
        x.style.color = "inherit";
      });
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

  els.save.addEventListener("click", async () => {
    try {
      const data = collect(els, seed, selectedAttendees, freqSelect, categorySelect);
      let saved;
      if (isNew) saved = await createEvent(data);
      else saved = await updateEvent(parent.id, data);
      const inviteList = [...newlyInvited].map((pk) => ({
        pubkey: pk,
        name: selectedAttendees.get(pk) || "",
      }));
      if (inviteList.length > 0) {
        sendInvite(saved, inviteList).catch((e) =>
          console.error("[calendar] sendInvite failed:", e),
        );
      }
      closeWindow(win);
    } catch (err) {
      console.error("[calendar] save event failed:", err);
    }
  });
  els.delete.disabled = isNew;
  els.delete.addEventListener("click", async () => {
    if (isNew) {
      closeWindow(win);
      return;
    }
    await handleDelete(parent, isRecurring, instanceOriginalStart, win);
  });

  showWindowGroup(win);
  setTimeout(() => els.title.focus(), 50);
  return win;
}

async function handleDelete(parent, isRecurring, instanceOriginalStart, win) {
  try {
    if (isRecurring && instanceOriginalStart != null) {
      // Recurring instance — ask which scope to delete.
      const choice = await confirmDialog(
        "Delete only this occurrence? OK deletes this one; Cancel will then ask about the entire series.",
        { title: "Delete event", okLabel: "Only this", cancelLabel: "Cancel" },
      );
      if (!choice) {
        const all = await confirmDialog("Delete the ENTIRE series instead?", {
          title: "Delete series",
          okLabel: "Delete series",
          cancelLabel: "Cancel",
        });
        if (!all) return;
        await deleteEvent(parent.id);
      } else {
        const nextEx = Array.isArray(parent.exdates) ? [...parent.exdates] : [];
        if (!nextEx.includes(instanceOriginalStart)) nextEx.push(instanceOriginalStart);
        await updateEvent(parent.id, { exdates: nextEx });
      }
    } else {
      await deleteEvent(parent.id);
    }
    closeWindow(win);
  } catch (err) {
    console.error("[calendar] delete event failed:", err);
  }
}

function newEventSeed(defaultDate) {
  const base = defaultDate ? startOfDay(defaultDate) : startOfDay(now());
  const start = new Date(base);
  start.setHours(9, 0, 0, 0);
  const end = new Date(start);
  end.setHours(10, 0, 0, 0);
  return {
    id: null,
    title: "",
    location: "",
    notes: "",
    category: "personal",
    allDay: false,
    dtStart: start.getTime(),
    dtEnd: end.getTime(),
    recur: null,
    exdates: [],
    overrides: {},
  };
}

// Wire a select-style button so it behaves like a select: clicking opens
// the project context menu, picking an item updates dataset.value and
// the visible label, and fires onChange. `options` may carry a `swatch`
// color which is reflected in both the menu item and the button face.
function makeSelect(button, options, onChange) {
  const labelEl = button.querySelector('[data-role="select-label"]');
  const swatchEl = button.querySelector('[data-role="select-swatch"]');
  function setValue(value, { fireChange = false } = {}) {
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
  button.addEventListener("click", (e) => {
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
  // Default to first option until populate() sets the real value.
  setValue(options[0].value);
  return { setValue, getValue: () => button.dataset.value };
}

function populate(els, e, freqSelect, categorySelect) {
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

  // Recurrence
  const r = e.recur || null;
  freqSelect.setValue(r?.freq || "none");
  els.interval.value = String(r?.interval || 1);
  if (r?.byday) {
    for (const cb of els.byday.querySelectorAll('input[type="checkbox"]')) {
      cb.checked = r.byday.includes(cb.value);
    }
  } else {
    // Default to dtStart's weekday for WEEKLY rules.
    const seedDow = WEEKDAY_CODES[new Date(e.dtStart).getDay()];
    for (const cb of els.byday.querySelectorAll('input[type="checkbox"]')) {
      cb.checked = cb.value === seedDow;
    }
  }
  if (r?.until) {
    els.rendInputs.find((r) => r.value === "on").checked = true;
    els.until.value = toDateInput(new Date(r.until));
  } else if (r?.count) {
    els.rendInputs.find((r) => r.value === "after").checked = true;
    els.count.value = String(r.count);
  } else {
    els.rendInputs.find((r) => r.value === "never").checked = true;
  }
  if (!els.until.value) els.until.value = toDateInput(addDays(new Date(e.dtStart), 90));
}

function populateByday(host) {
  host.replaceChildren();
  for (let i = 0; i < WEEKDAY_CODES.length; i++) {
    const lbl = document.createElement("label");
    applyStyle(lbl, BYDAY_LABEL_STYLE);
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = WEEKDAY_CODES[i];
    cb.style.margin = "0";
    const text = document.createElement("span");
    text.textContent = WEEKDAY_SHORT[i];
    lbl.appendChild(cb);
    lbl.appendChild(text);
    host.appendChild(lbl);
  }
}

function applyAllDay(els) {
  const off = els.allDay.checked;
  els.startTime.disabled = off;
  els.endTime.disabled = off;
}

// Toggle visibility on rows that carry explicit inline `display: flex`
// (legacy CSS used a `.cal-editor-body [hidden] { display: none
// !important }` rule to outrank the row layout — with the stylesheet
// gone we set display directly). The element's hidden attribute is
// still kept in sync for a11y semantics.
function setRowHidden(el, hidden, displayWhenShown = "flex") {
  el.hidden = hidden;
  el.style.display = hidden ? "none" : displayWhenShown;
}

function applyRecurUI(els) {
  const f = els.freq.dataset.value || "none";
  const off = f === "none";
  setRowHidden(els.intervalWrap, off, "inline-flex");
  setRowHidden(els.rowRend, off, "flex");
  setRowHidden(els.rowByday, f !== "WEEKLY", "flex");
  els.intervalUnit.textContent =
    f === "WEEKLY" ? "weeks" : f === "MONTHLY" ? "months" : f === "YEARLY" ? "years" : "";
}

async function populateAttendeePicker(els, selected, newlyInvited, onChange) {
  els.attendeeList.replaceChildren();
  // Pull the roster from Mail. Lazy-import so opening the editor without
  // ever invoking Mail doesn't fail.
  let peers = [];
  try {
    const { getKnownPeers } = await import("../../mail/net.js");
    peers = getKnownPeers().sort((a, b) => (b.lastSeen || 0) - (a.lastSeen || 0));
  } catch (e) {
    console.warn("[calendar] could not load peer roster:", e);
  }
  if (peers.length === 0) {
    const empty = document.createElement("div");
    applyStyle(empty, ATTENDEE_EMPTY_STYLE);
    empty.textContent = "No known peers yet. Open Buzz or send Mail first.";
    els.attendeeList.appendChild(empty);
    return;
  }
  for (const peer of peers) {
    if (selected.has(peer.pubkey)) continue;
    const row = document.createElement("button");
    row.type = "button";
    applyStyle(row, ATTENDEE_OPTION_STYLE);
    const display = peer.screenName || "(unnamed)";
    row.textContent = display + "  ·  " + peer.pubkey.slice(0, 12) + "…";
    row.addEventListener("mouseenter", () => {
      row.style.background = "rgb(var(--c-accent) / 0.1)";
    });
    row.addEventListener("mouseleave", () => {
      row.style.background = "transparent";
    });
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

function collect(els, seed, selectedAttendees, freqSelect, categorySelect) {
  const allDay = els.allDay.checked;
  const sd = parseDateInput(els.startDate.value) || startOfDay(new Date(seed.dtStart));
  const ed = parseDateInput(els.endDate.value) || sd;
  let dtStart, dtEnd;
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
    // Preserve existing exdates/overrides unless the rule changed; if the
    // rule is dropped, drop the recurrence state too.
    exdates: recur ? seed.exdates || [] : [],
    overrides: recur ? seed.overrides || {} : {},
    attendees,
    organizer: seed.organizer || "",
    organizerName: seed.organizerName || "",
  };
}

function collectRecur(els, dtStart, freqSelect) {
  const freq = freqSelect.getValue();
  if (freq === "none") return null;
  const interval = Math.max(1, parseInt(els.interval.value, 10) || 1);
  const rule = { freq, interval };
  if (freq === "WEEKLY") {
    const byday = [];
    for (const cb of els.byday.querySelectorAll('input[type="checkbox"]')) {
      if (cb.checked) byday.push(cb.value);
    }
    if (byday.length) rule.byday = byday;
  } else if (freq === "MONTHLY") {
    rule.bymonthday = new Date(dtStart).getDate();
  }
  const rendChecked = els.rendInputs.find((r) => r.checked)?.value || "never";
  if (rendChecked === "on") {
    const until = parseDateInput(els.until.value);
    if (until) {
      // Push to end-of-day so the last instance is included.
      until.setHours(23, 59, 59, 999);
      rule.until = until.getTime();
    }
  } else if (rendChecked === "after") {
    const n = Math.max(1, parseInt(els.count.value, 10) || 1);
    rule.count = n;
  }
  return rule;
}
