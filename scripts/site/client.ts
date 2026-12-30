// The page's own script, built into `assets/site.js`. Everything here is an
// extra: without it the columns are links, both languages show, and every page
// reads the same.

import type { TreeRow } from "./columns.ts";
import type { SearchRow } from "./pages.ts";

const root = document.documentElement;
const base = root.dataset.base ?? "";

const remember = (key: string, value: string): void => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage is off: the choice lasts for this page.
  }
};
const readJson = async <T>(name: string): Promise<T> =>
  (await (await fetch(`${base}/${name}`)).json()) as T;

// ── Light and dark ───────────────────────────────────────────────────

document.querySelector(".scheme")?.addEventListener("click", () => {
  const dark = root.dataset.scheme
    ? root.dataset.scheme === "dark"
    : matchMedia("(prefers-color-scheme: dark)").matches;
  const next = dark ? "light" : "dark";
  root.dataset.scheme = next;
  remember("yore-scheme", next);
});

// ── TypeScript and Wren ──────────────────────────────────────────────

const languages = document.querySelectorAll<HTMLButtonElement>(".langs button");
const showLanguage = (): void => {
  for (const button of languages) {
    button.setAttribute("aria-pressed", String(button.value === root.dataset.lang));
  }
};
for (const button of languages) {
  button.addEventListener("click", () => {
    root.dataset.lang = button.value;
    remember("yore-lang", button.value);
    showLanguage();
  });
}
showLanguage();

// ── The columns ──────────────────────────────────────────────────────

const OPEN_ROW = '[aria-expanded="true"], [aria-current]';

function browser(columns: HTMLElement, browse: HTMLElement): void {
  const isShowing = (): boolean =>
    !root.classList.contains("browser-closed") &&
    (root.classList.contains("browser-pinned") || scrollY < columns.offsetHeight);
  const sync = (): void => {
    browse.setAttribute("aria-expanded", String(isShowing()));
  };

  /** Bring a row to the middle of its column, whole rows only. */
  const center = (row: Element): void => {
    const column = row.closest(".col");
    if (!column) return;
    const { top, height } = row.getBoundingClientRect();
    if (!height) return;
    const y = top - column.getBoundingClientRect().top + column.scrollTop;
    column.scrollTop = height * Math.round(y / height - 4);
  };
  const reveal = (): void => {
    for (const column of columns.querySelectorAll(".col")) {
      const row = column.querySelector(OPEN_ROW);
      if (row) center(row);
    }
    columns.scrollLeft = columns.scrollWidth;
  };

  // Browse shows the columns, and part-way down a page holds them under the
  // bar. They push the text down rather than cover the line being read, and
  // give the room back when they go.
  browse.addEventListener("click", () => {
    const text = document.querySelector("main");
    const before = text?.getBoundingClientRect().top ?? 0;
    const wasPinned = root.classList.contains("browser-pinned");
    if (isShowing()) {
      if (scrollY < columns.offsetHeight) root.classList.add("browser-closed");
      root.classList.remove("browser-pinned");
    } else {
      root.classList.remove("browser-closed");
      root.classList.toggle("browser-pinned", scrollY > 0);
      reveal();
    }
    const isPinned = root.classList.contains("browser-pinned");
    if (text && isPinned !== wasPinned) {
      const wanted = before + (isPinned ? 1 : -1) * columns.offsetHeight;
      scrollBy(0, text.getBoundingClientRect().top - wanted);
    }
    sync();
  });
  addEventListener("scroll", sync, { passive: true });

  let tree: Promise<Record<string, TreeRow[]>> | undefined;
  const rowElement = (row: TreeRow): HTMLLIElement => {
    const item = document.createElement("li");
    const link = item.appendChild(document.createElement("a"));
    link.href = row.u;
    link.appendChild(document.createElement("span")).textContent = row.l;
    if (row.b) {
      link.dataset.branch = row.b;
      link.setAttribute("aria-expanded", "false");
    }
    return item;
  };
  /** Open a branch in place: its rows become the next column. */
  const open = async (link: HTMLAnchorElement): Promise<Element | undefined> => {
    const column = link.closest<HTMLElement>(".col");
    const branch = link.dataset.branch;
    if (!column || !branch) return undefined;
    tree ??= readJson("tree.json");
    let rows: TreeRow[] | undefined;
    try {
      rows = (await tree)[branch];
    } catch {
      tree = undefined;
    }
    if (!rows) {
      location.href = link.href;
      return undefined;
    }
    while (column.nextElementSibling) column.nextElementSibling.remove();
    if (column.dataset.of) {
      // Every section was open side by side; this one is now the open one.
      for (const other of columns.querySelectorAll(".fan")) if (other !== column) other.remove();
      for (const tab of columns.querySelectorAll<HTMLElement>(".root a")) {
        tab.removeAttribute("aria-current");
        if (tab.dataset.branch) {
          tab.setAttribute("aria-expanded", String(tab.dataset.branch === column.dataset.of));
        }
      }
      column.classList.remove("fan");
      delete column.dataset.of;
    }
    for (const other of column.querySelectorAll<HTMLElement>("a")) {
      other.removeAttribute("aria-current");
      if (other.hasAttribute("aria-expanded")) {
        other.setAttribute("aria-expanded", String(other === link));
      }
    }
    const stock = link.closest<HTMLElement>("[data-stock]")?.dataset.stock;
    if (stock) columns.dataset.stock = stock;
    const next = document.createElement("ul");
    next.className = "col";
    next.append(...rows.map(rowElement));
    columns.append(next);
    columns.scrollTo({ left: columns.scrollWidth, behavior: "smooth" });
    return next;
  };

  columns.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>("a[data-branch]");
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void open(link);
  });
  columns.addEventListener("keydown", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest<HTMLAnchorElement>("a");
    const column = link?.closest(".col");
    if (!link || !column) return;
    const focusIn = (list: Element | null | undefined): void => {
      (
        list?.querySelector<HTMLElement>(OPEN_ROW) ?? list?.querySelector<HTMLElement>("a")
      )?.focus();
    };
    const links = [...column.querySelectorAll<HTMLElement>("a")];
    const at = links.indexOf(link);
    if (event.key === "ArrowDown") links[at + 1]?.focus();
    else if (event.key === "ArrowUp") links[at - 1]?.focus();
    else if (event.key === "ArrowLeft") focusIn(column.previousElementSibling);
    else if (event.key === "ArrowRight") {
      if (link.dataset.branch) void open(link).then(focusIn);
      else focusIn(column.nextElementSibling);
    } else return;
    event.preventDefault();
  });

  followReading(columns, isShowing, center);
  sync();
  reveal();
}

/** Marks the part of the page being read in the page's own column. */
function followReading(
  columns: HTMLElement,
  isShowing: () => boolean,
  center: (row: Element) => void,
): void {
  const places = [...columns.querySelectorAll<HTMLAnchorElement>(".here a")].flatMap((link) => {
    const part = document.getElementById(decodeURIComponent(link.hash.slice(1)))?.closest(".part");
    return part ? [{ link, part }] : [];
  });
  if (!places.length) return;
  let marked: HTMLAnchorElement | undefined;
  let queued = false;
  const mark = (): void => {
    queued = false;
    if (!isShowing()) return;
    const edge = Number.parseFloat(getComputedStyle(root).scrollPaddingTop) + 8;
    let reading: HTMLAnchorElement | undefined;
    for (const { link, part } of places) {
      const box = part.getBoundingClientRect();
      if (box.height && box.top < edge) reading = link;
    }
    if (reading === marked) return;
    marked?.removeAttribute("aria-current");
    marked = reading;
    if (!marked) return;
    marked.setAttribute("aria-current", "location");
    center(marked);
  };
  const queue = (): void => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(mark);
  };
  addEventListener("scroll", queue, { passive: true });
  document.querySelector(".browse")?.addEventListener("click", queue);
}

const columns = document.querySelector<HTMLElement>(".columns");
const browse = document.querySelector<HTMLElement>(".browse");
if (columns && browse) browser(columns, browse);

// ── Search ───────────────────────────────────────────────────────────

const RESULTS = 40;

/** Pages holding every word, best title first. */
function find(index: readonly SearchRow[], query: string): SearchRow[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const phrase = words.join(" ");
  const rank = (title: string): number =>
    title === phrase ? 0 : title.startsWith(phrase) ? 1 : title.includes(phrase) ? 2 : 3;
  return index
    .flatMap((row) => {
      const title = row[0].toLowerCase();
      const all = `${title} ${row[4]}`;
      return words.every((word) => all.includes(word)) ? [{ row, rank: rank(title) }] : [];
    })
    .sort((a, b) => a.rank - b.rank || a.row[0].length - b.row[0].length)
    .slice(0, RESULTS)
    .map(({ row }) => row);
}

function search(box: HTMLElement, input: HTMLInputElement, list: HTMLElement): void {
  let index: Promise<SearchRow[]> | undefined;
  const load = (): Promise<SearchRow[]> => (index ??= readJson("search.json"));
  const say = (text: string): void => {
    const line = document.createElement("li");
    line.className = "none";
    line.textContent = text;
    list.replaceChildren(line);
  };
  const show = async (): Promise<void> => {
    const query = input.value;
    list.hidden = !query.trim();
    if (list.hidden) return;
    let rows: SearchRow[];
    try {
      rows = find(await load(), query);
    } catch {
      index = undefined;
      say("Search did not load. Try again.");
      return;
    }
    if (query !== input.value) return;
    if (!rows.length) {
      say(`Nothing found for “${query.trim()}”`);
      return;
    }
    list.replaceChildren(
      ...rows.map(([title, where, stock, address]) => {
        const item = document.createElement("li");
        const link = item.appendChild(document.createElement("a"));
        link.href = address;
        link.dataset.stock = stock;
        const place = link.appendChild(document.createElement("span"));
        place.className = "where";
        place.textContent = where;
        link.appendChild(document.createElement("span")).textContent = title;
        return item;
      }),
    );
  };
  input.addEventListener("focus", () => {
    // Fetched early; `show` reports a failure when it matters.
    load().catch(() => (index = undefined));
  });
  input.addEventListener("input", () => void show());
  box.addEventListener("keydown", (event) => {
    const links = [...list.querySelectorAll("a")];
    const at = links.findIndex((link) => link === document.activeElement);
    if (event.key === "ArrowDown") links[at + 1]?.focus();
    else if (event.key === "ArrowUp") (links[at - 1] ?? input).focus();
    else if (event.key === "Enter" && at < 0) links[0]?.click();
    else if (event.key === "Escape") {
      list.hidden = true;
      input.blur();
    } else return;
    event.preventDefault();
  });
  document.addEventListener("click", (event) => {
    if (event.target instanceof Node && !box.contains(event.target)) list.hidden = true;
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
    if (/^(?:INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName ?? "")) return;
    event.preventDefault();
    input.focus();
  });
}

const searchBox = document.querySelector<HTMLElement>(".search");
const searchInput = searchBox?.querySelector("input");
const searchList = searchBox?.querySelector<HTMLElement>(".results");
if (searchBox && searchInput && searchList) search(searchBox, searchInput, searchList);
