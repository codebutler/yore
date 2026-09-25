// Omnia store — the DOM-free data model that surrounds the section/corpus
// logic already in sections.ts: the Home/section/entry navigation history
// stack, the deterministic "Article of the Day" picker, the list status/hint
// text formatting, and the Home splash HTML template. The view (view.ts)
// owns ONLY widget construction, signal wiring, and the render calls that
// consume these results — see .claude/rules/gui-apps.md "Views are UI-only"
// (issue #438 W4).

import { now } from "../../../sdk/std/time.ts";
import { escapeHtml, type Entry, type Section } from "./sections.ts";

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
      const top = history[hIndex];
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
      return history[hIndex];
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
  const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
  let h = 0;
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
  return list[h % list.length];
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

// Faint engraving-style backdrop for the Contents splash — a ringed planet
// and a few line flourishes, à la the Encarta woodcut collage. Stroke-only
// so it inherits the foreground token (adapts to light/dark) at low opacity.
const SPLASH_ART = `
  <svg class="omnia-splash-art" viewBox="0 0 400 400" aria-hidden="true" fill="none"
       stroke="currentColor" stroke-width="2">
    <circle cx="150" cy="220" r="92"/>
    <ellipse cx="150" cy="220" rx="150" ry="34" transform="rotate(-20 150 220)"/>
    <circle cx="150" cy="220" r="60" stroke-dasharray="3 7"/>
    <path d="M120 150 q30 -40 60 0"/>
    <path d="M40 330 h220" stroke-dasharray="2 10"/>
    <circle cx="300" cy="90" r="5"/>
    <circle cx="340" cy="150" r="3"/>
    <circle cx="70" cy="110" r="3"/>
  </svg>`;

// Encarta-style "Contents" splash: serif wordmark + edition mark, a faint
// engraving-style backdrop, and a column of bold-label / italic-descriptor
// links. The art is line-only and inherits the fg token so it adapts to
// light/dark instead of hard-coding the sepia parchment palette.
export function homeSplashHtml(articleCount: number, aotd: Entry | null): string {
  return `
      <div class="omnia-splash">
        ${SPLASH_ART}
        <header class="omnia-splash-head">
          <div class="omnia-wordmark">OMNIA<span class="omnia-edition">1911</span></div>
          <div class="omnia-subtitle">encyclopedia</div>
        </header>
        <nav class="omnia-contents">
          <a class="omnia-link" data-section="encyclopedia">
            <strong>encyclopedia articles</strong>
            <em>find and view ${articleCount.toLocaleString()} articles</em>
          </a>
          <a class="omnia-link" data-section="dictionary">
            <strong>dictionary</strong>
            <em>look up word definitions</em>
          </a>
          ${
            aotd
              ? `<a class="omnia-link" data-xref="${escapeHtml(aotd.title)}">
                  <strong>article of the day</strong>
                  <em>${escapeHtml(aotd.title)}</em>
                </a>`
              : ""
          }
          <a class="omnia-link" data-random>
            <strong>surprise me</strong>
            <em>jump to a random article</em>
          </a>
        </nav>
      </div>`;
}
