// Sidebar: mini-month picker + category filters. The mini-month tracks
// its own browsed month (so the user can preview Nov 2003 in the sidebar
// while the main view stays on May), but clicking a day fires onPick to
// move the main view's focus.
//
// Driven imperatively (per-render DOM rebuilds for the day cells) — the
// caller hands us the DOM slots (`mmLabel`, `mmGrid`, `mmPrev`,
// `mmNext`, `catList`) directly so we never have to walk the DOM by
// class name. All styling lives inline (no app stylesheet).

import {
  addMonths,
  monthGridDays,
  sameDay,
  startOfMonth,
  formatMonthYear,
  WEEKDAY_SHORT,
  WEEKDAY_LABELS,
  MONTH_LABELS,
} from "./util/date.js";
import { CATEGORIES } from "./categories.js";
import { now } from "../../time.js";

// Day-of-week header cells in the mini-month grid.
const MM_DOW_STYLE = {
  textAlign: "center",
  fontSize: "11px",
  color: "rgb(var(--c-fg) / 0.6)",
};

// Day-of-month cell (button) in the mini-month grid.
const MM_DAY_BASE = {
  background: "transparent",
  border: "1px solid transparent",
  color: "inherit",
  font: "inherit",
  fontSize: "12px",
  padding: "1px 0",
  cursor: "var(--cursor-pointer)",
  textAlign: "center",
  lineHeight: "1.4",
};

// Category-filter row (label) — the swatch + checkbox + name layout.
const CAT_ROW_STYLE = {
  display: "flex",
  alignItems: "center",
  gap: "6px",
  padding: "2px 0",
  cursor: "var(--cursor-pointer)",
};

// Color swatch beside each category checkbox.
const CAT_SWATCH_STYLE = {
  width: "10px",
  height: "10px",
  borderRadius: "2px",
  flex: "0 0 auto",
};

function applyStyle(el, style) {
  for (const [k, v] of Object.entries(style)) {
    el.style.setProperty(camelToKebab(k), String(v));
  }
}

function camelToKebab(s) {
  return s.replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
}

// mount({mmLabel, mmGrid, mmPrev, mmNext, catList}, opts)
//   opts: { onPick(date), onFilterChange(activeKeysSet), getFocus() }
export function mount(els, opts) {
  const onPick = opts?.onPick || (() => {});
  const onFilterChange = opts?.onFilterChange || (() => {});
  const getFocus = opts?.getFocus || (() => now());

  const { mmLabel, mmGrid, mmPrev, mmNext, catList } = els;

  let browsing = startOfMonth(getFocus());
  const activeCategories = new Set(CATEGORIES.map((c) => c.key));

  function renderMini() {
    mmLabel.textContent = formatMonthYear(browsing);
    mmGrid.replaceChildren();
    for (const lbl of WEEKDAY_SHORT) {
      const head = document.createElement("span");
      applyStyle(head, MM_DOW_STYLE);
      head.textContent = lbl;
      mmGrid.appendChild(head);
    }
    const days = monthGridDays(browsing);
    const today = now();
    const focus = getFocus();
    for (const day of days) {
      const cell = document.createElement("button");
      cell.type = "button";
      applyStyle(cell, MM_DAY_BASE);
      const isOutside = day.getMonth() !== browsing.getMonth();
      const isToday = sameDay(day, today);
      const isFocus = sameDay(day, focus);
      if (isOutside) {
        cell.dataset.outside = "1";
        cell.style.color = "rgb(var(--c-fg) / 0.35)";
      }
      if (isToday) {
        cell.dataset.today = "1";
        cell.style.background = "rgb(var(--c-accent) / 0.18)";
        cell.style.borderColor = "rgb(var(--c-accent) / 0.6)";
      }
      if (isFocus) {
        cell.dataset.focus = "1";
        cell.style.outline = "1px solid rgb(var(--c-accent))";
        cell.style.fontWeight = "bold";
      }
      cell.textContent = String(day.getDate());
      cell.title =
        WEEKDAY_LABELS[day.getDay()] + ", " + MONTH_LABELS[day.getMonth()] + " " + day.getDate();
      cell.addEventListener("mouseenter", () => {
        if (!isToday) cell.style.background = "rgb(var(--c-accent) / 0.18)";
      });
      cell.addEventListener("mouseleave", () => {
        if (!isToday) cell.style.background = "transparent";
      });
      cell.addEventListener("click", () => {
        browsing = startOfMonth(day);
        onPick(new Date(day));
        renderMini();
      });
      mmGrid.appendChild(cell);
    }
  }

  mmPrev.addEventListener("click", () => {
    browsing = addMonths(browsing, -1);
    renderMini();
  });
  mmNext.addEventListener("click", () => {
    browsing = addMonths(browsing, 1);
    renderMini();
  });

  // Category filters — checkboxes feed an in-memory Set that callers
  // read via getActiveCategories(). All on by default; toggling one off
  // hides its events in the main view without touching persisted data.
  for (const cat of CATEGORIES) {
    const row = document.createElement("div");
    const label = document.createElement("label");
    applyStyle(label, CAT_ROW_STYLE);
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = true;
    input.addEventListener("change", () => {
      if (input.checked) activeCategories.add(cat.key);
      else activeCategories.delete(cat.key);
      onFilterChange(activeCategories);
    });
    const swatch = document.createElement("span");
    applyStyle(swatch, CAT_SWATCH_STYLE);
    swatch.style.background = cat.color;
    const name = document.createElement("span");
    name.textContent = cat.label;
    label.appendChild(input);
    label.appendChild(swatch);
    label.appendChild(name);
    row.appendChild(label);
    catList.appendChild(row);
  }

  renderMini();

  return {
    setBrowsing(d) {
      browsing = startOfMonth(d);
      renderMini();
    },
    refresh() {
      renderMini();
    },
    getActiveCategories() {
      return activeCategories;
    },
  };
}
