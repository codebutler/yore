// Omnia store — the DOM-free data model that surrounds the section/corpus
// logic already in sections.ts: the Home/section/entry navigation history
// stack, the deterministic "Article of the Day" picker, the list status/hint
// text formatting, and the Home splash's links. The view (view.ts) owns ONLY
// widget construction, signal wiring, and the render calls that consume
// these results — see .claude/rules/gui-apps.md "Views are UI-only"
// (issue #438 W4).

import { now } from "../../sdk/std/time.ts";
import type { Entry, Section } from "./sections.ts";
import { itemAt } from "../../sdk/std/array.ts";

// ── Navigation history (Home / section / entry) ─────────────────────────

export type HistoryView =
  | { type: "home" }
  | { type: "section"; key: string }
  | { type: "entry"; sectionKey: string; entry: Entry };

export interface OmniaHistory {
  canBack(): boolean;
  canForward(): boolean;
  /** Record a view (collapsing consecutive Home→Home duplicates, dropping
   * any forward entries), UNLESS a restore is in progress. Returns true if
   * it actually recorded — callers use that to decide whether to refresh
   * the nav-button signals. */
  record(view: HistoryView): boolean;
  /** Move the index by `delta` and return the view landed on, or null if
   * that would go out of bounds (index is left unchanged). */
  go(delta: number): HistoryView | null;
  /** Suppress `record` while a Back/Forward replay is in flight. */
  setRestoring(v: boolean): void;
}

export function createOmniaHistory(): OmniaHistory {
  const history: HistoryView[] = [];
  let hIndex = -1;
  let restoring = false;

  return {
    canBack: () => hIndex > 0,
    canForward: () => hIndex < history.length - 1,
    record(view: HistoryView): boolean {
      if (restoring) return false;
      // Collapse consecutive duplicates (e.g. Home → Home).
      const top = itemAt(history, hIndex);
      if (top && top.type === view.type && top.type === "home") return false;
      history.length = hIndex + 1; // drop any forward entries
      history.push(view);
      hIndex = history.length - 1;
      return true;
    },
    go(delta: number): HistoryView | null {
      const next = hIndex + delta;
      if (next < 0 || next >= history.length) return null;
      hIndex = next;
      return history[hIndex] ?? null;
    },
    setRestoring(v: boolean): void {
      restoring = v;
    },
  };
}

// ── Article of the Day ───────────────────────────────────────────────────

// Deterministic "Article of the Day": same article for everyone on a given
// calendar day, derived from the date so it rotates without storing state.
export function pickOfTheDay(list: Entry[]): Entry {
  const d = new Date(now());
  const key = `${String(d.getFullYear())}-${String(d.getMonth())}-${String(d.getDate())}`;
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  const entry = list[h % list.length];
  if (!entry) throw new Error("Cannot choose an article from an empty section list");
  return entry;
}

// ── Full-text search capability ──────────────────────────────────────────

// Only Encyclopedia currently implements searchFull; checking the method's
// presence (rather than object identity against a hardcoded section) is
// behaviorally identical today and generalizes if another section grows one.
export function sectionSupportsFullText(section: Section): boolean {
  return typeof section.searchFull === "function";
}

// ── List status / hint text ──────────────────────────────────────────────

export const FULL_TEXT_UNAVAILABLE_HINT = "Full-text index isn’t on this disc — searching titles.";

export function searchingFullTextStatus(q: string): string {
  return `Searching full text for “${q}”…`;
}

export function fullTextFallbackStatus(count: number, q: string): string {
  return `${count.toLocaleString()} title matches for “${q}”`;
}

export function listStatus(opts: {
  results: Entry[];
  query: string;
  fullText: boolean;
  letter: string;
  sectionLabel: string;
}): string {
  const { results, query: q, fullText, letter, sectionLabel } = opts;
  if (!results.length) return `${sectionLabel}: ready`;
  const n = results.length.toLocaleString();
  if (fullText) {
    return `${n} article${results.length === 1 ? "" : "s"} mention “${q}”`;
  }
  return `${n} ${q ? "result" : "article"}${results.length === 1 ? "" : "s"}${
    q ? ` for “${q}”` : ` under ${letter}`
  }`;
}

export function listHint(opts: {
  results: Entry[];
  query: string;
  fullText: boolean;
  sectionHint: string;
}): { shown: boolean; text: string } {
  const { results, query: q, fullText, sectionHint } = opts;
  return {
    shown: results.length === 0,
    text: q ? (fullText ? `No articles mention “${q}”.` : `No results for “${q}”.`) : sectionHint,
  };
}

// ── Home splash ───────────────────────────────────────────────────────────

/** What a Contents-splash link does when clicked. */
export type HomeAction =
  | { readonly type: "section"; readonly key: string }
  | { readonly type: "xref"; readonly title: string }
  | { readonly type: "random" };

/** One Contents-splash link: a bold label over an italic descriptor. */
export interface HomeLink {
  readonly title: string;
  readonly detail: string;
  readonly action: HomeAction;
}

// Encarta-style "Contents" splash: the view draws a serif wordmark + edition
// mark over a faint engraving (the `omnia-engraving` glyph) and this column
// of links. The Article of the Day row appears only when the corpus disc is
// already installed (the caller passes null otherwise).
export function homeSplashLinks(articleCount: number, aotd: Entry | null): HomeLink[] {
  const links: HomeLink[] = [
    {
      title: "encyclopedia articles",
      detail: `find and view ${articleCount.toLocaleString()} articles`,
      action: { type: "section", key: "encyclopedia" },
    },
    {
      title: "dictionary",
      detail: "look up word definitions",
      action: { type: "section", key: "dictionary" },
    },
  ];
  if (aotd)
    links.push({
      title: "article of the day",
      detail: aotd.title,
      action: { type: "xref", title: aotd.title },
    });
  links.push({
    title: "surprise me",
    detail: "jump to a random article",
    action: { type: "random" },
  });
  return links;
}
