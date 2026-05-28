// Sidebar: mini-month picker + category filters. The mini-month tracks
// its own browsed month (so the user can preview Nov 2003 in the sidebar
// while the main view stays on May), but clicking a day fires onPick to
// move the main view's focus.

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

// mount(root, { onPick(date), onFilterChange(activeKeysSet), getFocus() })
export function mount(root, opts) {
  const onPick = opts?.onPick || (() => {});
  const onFilterChange = opts?.onFilterChange || (() => {});
  const getFocus = opts?.getFocus || (() => now());

  const mmRoot = root.querySelector(".cal-minimonth");
  const mmLabel = root.querySelector(".cal-mm-label");
  const mmGrid = root.querySelector(".cal-mm-grid");
  const mmPrev = root.querySelector(".cal-mm-prev");
  const mmNext = root.querySelector(".cal-mm-next");
  const catList = root.querySelector(".cal-cat-list");

  let browsing = startOfMonth(getFocus());
  const activeCategories = new Set(CATEGORIES.map((c) => c.key));

  function renderMini() {
    mmLabel.textContent = formatMonthYear(browsing);
    mmGrid.replaceChildren();
    for (const lbl of WEEKDAY_SHORT) {
      const head = document.createElement("span");
      head.className = "cal-mm-dow";
      head.textContent = lbl;
      mmGrid.appendChild(head);
    }
    const days = monthGridDays(browsing);
    const today = now();
    const focus = getFocus();
    for (const day of days) {
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "cal-mm-day";
      cell.textContent = String(day.getDate());
      cell.title =
        WEEKDAY_LABELS[day.getDay()] + ", " + MONTH_LABELS[day.getMonth()] + " " + day.getDate();
      if (day.getMonth() !== browsing.getMonth()) cell.dataset.outside = "1";
      if (sameDay(day, today)) cell.dataset.today = "1";
      if (sameDay(day, focus)) cell.dataset.focus = "1";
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
    const li = document.createElement("li");
    const label = document.createElement("label");
    label.className = "cal-cat-row";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = true;
    input.addEventListener("change", () => {
      if (input.checked) activeCategories.add(cat.key);
      else activeCategories.delete(cat.key);
      onFilterChange(activeCategories);
    });
    const swatch = document.createElement("span");
    swatch.className = "cal-cat-swatch";
    swatch.style.background = cat.color;
    const name = document.createElement("span");
    name.className = "cal-cat-name";
    name.textContent = cat.label;
    label.appendChild(input);
    label.appendChild(swatch);
    label.appendChild(name);
    li.appendChild(label);
    catList.appendChild(li);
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
