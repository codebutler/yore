// compat-store.ts — the ARDI Executor Compatibility Database (issue #597).
// Data is a static JSON scraped from the archived ardi.com compat_search /
// compat_detail pages (Wayback Machine, 2005 snapshot): 598 applications
// with a compatibility rating, category, description, publisher info, and
// user-submitted compatibility comments. Loaded lazily on first window open
// (the JSON is ~500KB — never part of the base app load). Pure logic
// (filtering, category enumeration) stays headless-importable for bun tests.

export type CompatRating = "HIGH" | "MEDIUM" | "LOW" | "NONE";

export interface CompatComment {
  tested_with: string;
  by: string;
  comment: string;
  by_email?: string;
}

export interface CompatEntry {
  app_id: number;
  name: string;
  rating: CompatRating;
  description?: string;
  category?: string;
  publisher?: string;
  publisher_website?: string;
  webpage?: string;
  comments: CompatComment[];
  /** Original archived compat_detail.php page. */
  source_url?: string;
  /** Present on the 11 apps whose detail page was never archived. */
  note?: string;
}

export interface CompatFilter {
  /** Case-insensitive substring match on the app name. */
  name: string;
  /** Exact category, or "" for all. */
  category: string;
  /** Exact rating, or "" for all. */
  rating: CompatRating | "";
}

export const RATINGS: readonly CompatRating[] = ["HIGH", "MEDIUM", "LOW", "NONE"];

export function filterEntries(
  entries: readonly CompatEntry[],
  filter: CompatFilter,
): CompatEntry[] {
  const q = filter.name.trim().toLowerCase();
  return entries.filter(
    (e) =>
      (!q || e.name.toLowerCase().includes(q)) &&
      (!filter.category || e.category === filter.category) &&
      (!filter.rating || e.rating === filter.rating),
  );
}

/** Distinct categories present in the data, sorted. */
export function categoriesOf(entries: readonly CompatEntry[]): string[] {
  const set = new Set<string>();
  for (const e of entries) if (e.category) set.add(e.category);
  return [...set].sort((a, b) => a.localeCompare(b));
}

let loadPromise: Promise<CompatEntry[]> | null = null;

/** Fetch + cache the database. Concurrent callers share one in-flight load;
 *  a failed load clears the cache so the next open retries. */
export function loadCompatDb(): Promise<CompatEntry[]> {
  return (loadPromise ||= fetch(new URL("./ardi-compat.json", import.meta.url))
    .then((r) => {
      if (!r.ok) throw new Error(`compat db fetch failed: ${String(r.status)}`);
      return r.json() as Promise<CompatEntry[]>;
    })
    .catch((err: unknown) => {
      loadPromise = null;
      throw err;
    }));
}
