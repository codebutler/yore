// The page's own script, built into `assets/site.js`. Everything here is an
// extra: without it the panes are links, both languages show, and every page
// reads the same.

import type { IndexFile, PostRow, SearchRow } from "./pages.ts";
import type { TreeRow } from "./tree.ts";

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

// ── Panes ────────────────────────────────────────────────────────────

const pane = document.querySelector<HTMLElement>("#site-pane");
const paneButton = document.querySelector(".panebutton");
if (pane && paneButton) {
  paneButton.addEventListener("click", () => {
    const isShown = pane.classList.toggle("shown");
    paneButton.setAttribute("aria-expanded", String(isShown));
    if (isShown) showRow(pane.querySelector("[aria-current]"));
  });
}

const session = {
  read(key: string): string | null {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  write(key: string, value: string): void {
    try {
      sessionStorage.setItem(key, value);
    } catch {
      // Storage is off: the pane opens at the page's row.
    }
  },
};

/** The part of a pane that scrolls around `row`. */
const scrollerOf = (row: Element): Element | null => row.closest(".tree, .posts");

/** Put a row where it was in the pane when it was clicked on the last page, or
 *  a third of the way down. */
function showRow(row: Element | null): void {
  const scroller = row && scrollerOf(row);
  if (!scroller || !scroller.clientHeight) return;
  const saved = Number(session.read("yore-row") ?? "NaN");
  const wanted =
    saved >= 0 && saved < scroller.clientHeight - 24 ? saved : scroller.clientHeight / 3;
  const at = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  scroller.scrollTop += at - wanted;
}
document.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  const row = event.target.closest(".tree a, .posts li a");
  const scroller = row && scrollerOf(row);
  if (!scroller) return;
  const at = row.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  session.write("yore-row", String(Math.round(at)));
});

// ── Help's tree ──────────────────────────────────────────────────────

const OPEN_BRANCHES = "yore-open";

function helpTree(tree: HTMLElement): void {
  let branches: Promise<Record<string, TreeRow[]>> | undefined;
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
  const remembered = (): void => {
    const open = [...tree.querySelectorAll<HTMLElement>('[aria-expanded="true"]')];
    session.write(OPEN_BRANCHES, JSON.stringify(open.map((link) => link.dataset.branch)));
  };
  const setOpen = async (link: HTMLAnchorElement, isOpen: boolean): Promise<boolean> => {
    const { branch } = link.dataset;
    const list = link.nextElementSibling;
    if (list instanceof HTMLElement) list.hidden = !isOpen;
    else if (isOpen && branch) {
      branches ??= readJson("tree.json");
      let rows: TreeRow[] | undefined;
      try {
        rows = (await branches)[branch];
      } catch {
        branches = undefined;
      }
      if (!rows) return false;
      const added = document.createElement("ul");
      added.append(...rows.map(rowElement));
      if (!link.nextElementSibling) link.after(added);
    }
    link.setAttribute("aria-expanded", String(isOpen));
    return true;
  };
  const toggle = async (link: HTMLAnchorElement): Promise<void> => {
    const isOpen = link.getAttribute("aria-expanded") !== "true";
    // Without the tree's data the row is still a link to the first page.
    if (!(await setOpen(link, isOpen))) location.href = link.href;
    else remembered();
  };

  tree.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const link = event.target.closest<HTMLAnchorElement>("a[data-branch]");
    if (!link || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void toggle(link);
  });
  tree.addEventListener("keydown", (event) => {
    if (!(event.target instanceof HTMLAnchorElement)) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = event.target;
    const rows = [...tree.querySelectorAll("a")].filter((row) => row.offsetParent);
    const at = rows.indexOf(link);
    const isOpen = link.getAttribute("aria-expanded");
    if (event.key === "ArrowDown") rows[at + 1]?.focus();
    else if (event.key === "ArrowUp") rows[at - 1]?.focus();
    else if (event.key === "Home") rows[0]?.focus();
    else if (event.key === "End") rows.at(-1)?.focus();
    else if (event.key === "ArrowRight") {
      if (isOpen === "false") void toggle(link);
      else if (isOpen) rows[at + 1]?.focus();
    } else if (event.key === "ArrowLeft") {
      if (isOpen === "true") void toggle(link);
      else link.closest("ul")?.parentElement?.querySelector("a")?.focus();
    } else return;
    event.preventDefault();
  });

  // The branches the reader had open on the last page are open here too.
  const restore = async (): Promise<void> => {
    const saved: unknown = JSON.parse(session.read(OPEN_BRANCHES) ?? "[]");
    if (!Array.isArray(saved)) return;
    // Outer branches come first, so each one's row is there when its turn comes.
    for (const branch of saved) {
      if (typeof branch !== "string") continue;
      const link = tree.querySelector<HTMLAnchorElement>(`[data-branch="${CSS.escape(branch)}"]`);
      if (link?.getAttribute("aria-expanded") === "false") await setOpen(link, true);
    }
    showRow(tree.querySelector("[aria-current]"));
    remembered();
  };
  showRow(tree.querySelector("[aria-current]"));
  void restore();
}
const tree = document.querySelector<HTMLElement>(".tree");
if (tree) helpTree(tree);

// ── Help's tabs ──────────────────────────────────────────────────────

const tabs = [...document.querySelectorAll<HTMLElement>(".tabs button")];
const viewOf = (tab: HTMLElement): HTMLElement | null =>
  document.getElementById(tab.getAttribute("aria-controls") ?? "");
for (const tab of tabs) {
  tab.addEventListener("click", () => {
    for (const other of tabs) {
      const view = viewOf(other);
      if (view) view.hidden = other !== tab;
      other.setAttribute("aria-selected", String(other === tab));
    }
    viewOf(tab)?.querySelector("input")?.focus();
  });
}

type IndexRow = readonly [label: string, address: string, where?: string];

/** Rows added at a time: the index has thousands. */
const ROWS = 200;

/** A field over a list that narrows as it is typed. */
function finder(view: HTMLElement | null, find: (query: string) => Promise<IndexRow[]>): void {
  const input = view?.querySelector("input");
  const list = view?.querySelector("ul");
  if (!view || !input || !list) return;
  let rows: IndexRow[] = [];
  const more = (): void => {
    const next = rows.slice(list.childElementCount, list.childElementCount + ROWS);
    list.append(
      ...next.map(([label, address, where]) => {
        const item = document.createElement("li");
        const link = item.appendChild(document.createElement("a"));
        link.href = address;
        for (const text of where === undefined ? [label] : [label, where]) {
          link.appendChild(document.createElement("span")).textContent = text;
        }
        return item;
      }),
    );
  };
  const show = async (): Promise<void> => {
    const query = input.value;
    try {
      rows = await find(query);
    } catch {
      message(list, "The list did not load. Try again.");
      return;
    }
    if (query !== input.value) return;
    list.replaceChildren();
    list.scrollTop = 0;
    if (rows.length) more();
    else if (query.trim()) message(list, "Nothing found");
  };
  input.addEventListener("focus", () => {
    if (!list.childElementCount) void show();
  });
  input.addEventListener("input", () => void show());
  list.addEventListener(
    "scroll",
    () => {
      if (list.scrollTop + list.clientHeight > list.scrollHeight - 200) more();
    },
    { passive: true },
  );
}

const message = (list: Element, text: string): void => {
  const line = document.createElement("li");
  line.className = "none";
  line.textContent = text;
  list.replaceChildren(line);
};

/** One fetch, made when it is first needed and again if it failed. */
function lazy<T>(name: string): () => Promise<T> {
  let loading: Promise<T> | undefined;
  return () => {
    loading ??= readJson<T>(name).catch((error: unknown) => {
      loading = undefined;
      throw error;
    });
    return loading;
  };
}
const searchIndex = lazy<SearchRow[]>("search.json");
const indexFile = lazy<IndexFile>("index.json");
const nameIndex = async (): Promise<IndexRow[]> => {
  const { pages, names } = await indexFile();
  return names.map(([label, page]) => [label, pages[page] ?? ""]);
};

finder(document.getElementById("help-index"), async (query) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const names = await nameIndex();
  if (!words.length) return names;
  const hits = names.filter(([label]) => words.every((w) => label.toLowerCase().includes(w)));
  const starts = ([label]: IndexRow): boolean => label.toLowerCase().startsWith(words.join(" "));
  return [...hits.filter(starts), ...hits.filter((row) => !starts(row))];
});
finder(document.getElementById("help-search"), async (query) => {
  if (!query.trim()) return [];
  const pages = (await searchIndex()).filter((row) => row[1] !== "Blog");
  return find(pages, query).map(([title, where, address]) => [title, address, where]);
});

// ── On this page ─────────────────────────────────────────────────────

const WIDE = matchMedia("(min-width: 1280px)");
const contents = document.querySelectorAll<HTMLDetailsElement>(".toc");
const layOutContents = (): void => {
  for (const toc of contents) toc.open = WIDE.matches;
};
if (contents.length) {
  layOutContents();
  WIDE.addEventListener("change", layOutContents);
  const places = [...contents].flatMap((toc) =>
    [...toc.querySelectorAll("a")].flatMap((link) => {
      const heading = document.getElementById(decodeURIComponent(link.hash.slice(1)));
      return heading ? [{ toc, link, heading }] : [];
    }),
  );
  let marked: HTMLAnchorElement | undefined;
  let queued = false;
  /** Marks the place being read. */
  const mark = (): void => {
    queued = false;
    if (!WIDE.matches) return;
    const edge = Number.parseFloat(getComputedStyle(root).scrollPaddingTop) + 8;
    const reading = places
      .filter(({ heading }) => heading.offsetParent && heading.getBoundingClientRect().top < edge)
      .at(-1);
    if (reading?.link === marked) return;
    marked?.removeAttribute("aria-current");
    marked = reading?.link;
    if (!reading) return;
    const { toc, link } = reading;
    link.setAttribute("aria-current", "location");
    const at = link.getBoundingClientRect().top - toc.getBoundingClientRect().top;
    if (at < 40 || at > toc.clientHeight - 40) toc.scrollTop += at - toc.clientHeight / 3;
  };
  const queue = (): void => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(mark);
  };
  addEventListener("scroll", queue, { passive: true });
  queue();
}

// ── Beacon's posts ───────────────────────────────────────────────────

const READ_POSTS = "yore-read";

function postList(posts: HTMLElement): void {
  const list = posts.querySelector("ul");
  if (!list) return;
  let saved: unknown;
  try {
    saved = JSON.parse(localStorage.getItem(READ_POSTS) ?? "[]");
  } catch {
    // Storage is off: every post looks unread.
  }
  const read = new Set<unknown>(Array.isArray(saved) ? saved : []);
  const nameOf = (link: HTMLAnchorElement): string => link.pathname.split("/").at(-2) ?? "";
  // A list opens on a post without the reader choosing it.
  const current = posts.querySelector<HTMLAnchorElement>("[aria-current]");
  if (current?.pathname === location.pathname) {
    read.add(nameOf(current));
    remember(READ_POSTS, JSON.stringify([...read]));
  }
  const markRead = (links: Iterable<HTMLAnchorElement>): void => {
    for (const link of links) link.classList.toggle("read", read.has(nameOf(link)));
  };
  markRead(list.querySelectorAll("a"));
  showRow(current);

  // A page carries the posts around its own; the rest come when the list is used.
  const from = Number(list.dataset.from ?? "NaN");
  if (Number.isNaN(from)) return;
  const byline = list.querySelector("span")?.textContent.replace(/\S+$/, "") ?? "";
  const rowElement = ([title, day, address]: PostRow): HTMLLIElement => {
    const item = document.createElement("li");
    const link = item.appendChild(document.createElement("a"));
    link.href = address;
    link.appendChild(document.createElement("strong")).textContent = title;
    link.appendChild(document.createElement("span")).textContent = byline + day;
    markRead([link]);
    return item;
  };
  let isFilled = false;
  const fill = async (): Promise<void> => {
    if (isFilled) return;
    isFilled = true;
    let all: PostRow[];
    try {
      all = await readJson("posts.json");
    } catch {
      isFilled = false;
      return;
    }
    const { scrollTop, scrollHeight } = posts;
    const shown = list.childElementCount;
    list.prepend(...all.slice(0, from).map(rowElement));
    posts.scrollTop = scrollTop + posts.scrollHeight - scrollHeight;
    list.append(...all.slice(from + shown).map(rowElement));
  };
  for (const type of ["pointerenter", "focusin", "touchstart"]) {
    posts.addEventListener(type, () => void fill(), { passive: true });
  }
}
const posts = document.querySelector<HTMLElement>(".posts");
if (posts) postList(posts);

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
      const all = `${title} ${row[3]}`;
      return words.every((word) => all.includes(word)) ? [{ row, rank: rank(title) }] : [];
    })
    .sort((a, b) => a.rank - b.rank || a.row[0].length - b.row[0].length)
    .slice(0, RESULTS)
    .map(({ row }) => row);
}

function search(box: HTMLElement, input: HTMLInputElement, list: HTMLElement): void {
  const show = async (): Promise<void> => {
    const query = input.value;
    list.hidden = !query.trim();
    if (list.hidden) return;
    let rows: SearchRow[];
    try {
      rows = find(await searchIndex(), query);
    } catch {
      message(list, "Search did not load. Try again.");
      return;
    }
    if (query !== input.value) return;
    if (!rows.length) {
      message(list, "Nothing found");
      return;
    }
    list.replaceChildren(
      ...rows.map(([title, where, address]) => {
        const item = document.createElement("li");
        const link = item.appendChild(document.createElement("a"));
        link.href = address;
        link.appendChild(document.createElement("span")).textContent = title;
        link.appendChild(document.createElement("span")).textContent = where;
        return item;
      }),
    );
  };
  input.addEventListener("focus", () => {
    // Fetched early; `show` reports a failure when it matters.
    searchIndex().catch(() => undefined);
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
