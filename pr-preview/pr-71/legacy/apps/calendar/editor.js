// Event editor — opens a utility cb-window per call (multiple events
// can be edited concurrently, same pattern as Mail's compose drafts).
//
// When the user clicks a chip from a view, the view passes the
// *instance* (post-expansion). For recurring events we always edit the
// parent series; delete prompts for "this instance vs entire series"
// because skipping a single occurrence (via exdate) is the common case
// recurring users want.

import { importCss } from "../../css-import.js";
// Adopted into this window's shadow root by mountWindow (manifest `styles`),
// not the global document — the window is isolated. Same cached sheet the
// main Calendar window uses (importCss is per-URL cached).
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow } from "../../app-mount.js";
import { isMobile } from "../../mobile.js";
import { loadTemplate } from "../../template-loader.js";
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

let counter = 0;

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
    styles: [styleSheet],
    body: () => loadTemplate("legacy/apps/calendar/template.html", "tpl-calendar-editor"),
  });
  // Body content lives in the window's content root (shadow root when
  // isolated). Query through it rather than the window element.
  const root = win.$root;
  if (!isMobile()) {
    win.style.width = "520px";
    win.style.height = "620px";
  } else {
    // On mobile let the utility window claim the viewport's working area
    // (centered by app-mount). 520px would clip off a phone's narrow side.
    win.style.width = "min(96vw, 520px)";
    win.style.height = "min(92vh, 620px)";
  }

  const els = {
    title: root.querySelector(".cal-editor-title"),
    startDate: root.querySelector(".cal-editor-start-date"),
    startTime: root.querySelector(".cal-editor-start-time"),
    endDate: root.querySelector(".cal-editor-end-date"),
    endTime: root.querySelector(".cal-editor-end-time"),
    allDay: root.querySelector(".cal-editor-allday"),
    category: root.querySelector(".cal-editor-category"),
    location: root.querySelector(".cal-editor-location"),
    notes: root.querySelector(".cal-editor-notes"),
    save: root.querySelector(".cal-editor-save"),
    cancel: root.querySelector(".cal-editor-cancel"),
    delete: root.querySelector(".cal-editor-delete"),
    freq: root.querySelector(".cal-editor-freq"),
    intervalWrap: root.querySelector(".cal-editor-interval-wrap"),
    interval: root.querySelector(".cal-editor-interval"),
    intervalUnit: root.querySelector(".cal-editor-interval-unit"),
    rowByday: root.querySelector(".cal-editor-row-byday"),
    byday: root.querySelector(".cal-editor-byday"),
    rowRend: root.querySelector(".cal-editor-row-rend"),
    rendInputs: root.querySelectorAll(
      'input[type="radio"][value="never"], input[type="radio"][value="on"], input[type="radio"][value="after"]',
    ),
    until: root.querySelector(".cal-editor-until"),
    count: root.querySelector(".cal-editor-count"),
    attendeeChips: root.querySelector(".cal-editor-attendee-chips"),
    attendeeList: root.querySelector(".cal-editor-attendee-list"),
    attendeeDetails: root.querySelector(".cal-editor-attendee-picker"),
  };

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

// Wire a `.cal-select-btn` so it behaves like a select: clicking opens
// the project context menu, picking an item updates dataset.value and
// the visible label, and fires onChange. `options` may carry a `swatch`
// color which is reflected in both the menu item and the button face.
function makeSelect(button, options, onChange) {
  const labelEl = button.querySelector(".cal-select-label");
  const swatchEl = button.querySelector(".cal-select-swatch");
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
    els.rowRend.querySelector('input[type="radio"][value="on"]').checked = true;
    els.until.value = toDateInput(new Date(r.until));
  } else if (r?.count) {
    els.rowRend.querySelector('input[type="radio"][value="after"]').checked = true;
    els.count.value = String(r.count);
  } else {
    els.rowRend.querySelector('input[type="radio"][value="never"]').checked = true;
  }
  if (!els.until.value) els.until.value = toDateInput(addDays(new Date(e.dtStart), 90));
}

function populateByday(host) {
  host.replaceChildren();
  for (let i = 0; i < WEEKDAY_CODES.length; i++) {
    const lbl = document.createElement("label");
    lbl.className = "cal-editor-byday-day";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.value = WEEKDAY_CODES[i];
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

function applyRecurUI(els) {
  const f = els.freq.dataset.value || "none";
  const off = f === "none";
  els.intervalWrap.hidden = off;
  els.rowRend.hidden = off;
  els.rowByday.hidden = f !== "WEEKLY";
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
  const rendChecked = [...els.rendInputs].find((r) => r.checked)?.value || "never";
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
