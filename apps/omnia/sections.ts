// Omnia section modules — pure corpus logic, no DOM. Each section is a small
// module with an index loader, a per-entry loader, and a search filter, so
// adding World Nations / Thesaurus / etc. later is just another entry in
// buildSections(). All content is public-domain, shipped on the on-demand
// Omnia disc package (issue #288) and read off the mounted volume via the VFS.

import { ensureDisc } from "../../sdk/system/packages.ts";
import { readMaybeGzText } from "../../sdk/system/packages/internal/gz.ts";
import { readBlob, stat as vfsStat, appDataFolder } from "../../sdk/system/files.ts";
import { queryTerms, shardsForTerms, rankDocs } from "../../sdk/std/fts.ts";
import { parse } from "../../sdk/std/json.ts";
import { itemAt } from "../../sdk/std/array.ts";
import {
  bucketIndex,
  dictionaryIndex,
  articles,
  definitions,
  documentIds,
  postingShard,
  type BucketIndexRow,
  type DictionaryIndexRow,
  type PostingShard,
  type ArticleRow,
} from "./corpus-data.ts";

type BucketEntry = Entry & BucketIndexRow;
type DictionaryEntry = Entry & DictionaryIndexRow;

export const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ#".split("");

// The Omnia corpus ships as an on-demand disc package (issue #288): the heavy
// content lives on R2, not in the repo. ensureDisc("omnia") installs it on
// first use (the Setup wizard) and mounts it read-only at
// "/Discs/Omnia Reference"; thereafter it's instant + offline. Every section
// read goes through the mounted volume via the VFS.
// STOPGAP: the packages service keeps installed discs in its data folder
// (sdk/system/packages/internal/discs.ts). Asking whether a disc is installed
// wants a public packages seam; until one exists this mirrors its lookup.
const discPath = (name: string) => `${appDataFolder("packages")}/Discs/${name}`;

let basePromise: Promise<string> | null = null;
export function corpusBase(): Promise<string> {
  if (!basePromise) {
    basePromise = ensureDisc("omnia").catch((err: unknown) => {
      basePromise = null; // don't cache a cancel/failure — allow a later retry
      throw err;
    });
  }
  return basePromise;
}

// Is the disc already installed? Lets Home surface the Article of the Day
// only when it won't trigger the Setup wizard on launch.
export async function corpusInstalled(): Promise<boolean> {
  return !!(await vfsStat(discPath("omnia.iso")));
}

// The EB1911 plate scans ship as a SECOND, optional disc (#291) — image-heavy,
// so the user opts into it. The reader resolves a figure's <img> only when this
// disc is already installed; otherwise it offers a one-click install. Mirrors
// corpusBase/corpusInstalled but for "omnia-images".
let imagesBasePromise: Promise<string> | null = null;
export function imagesBase(): Promise<string> {
  if (!imagesBasePromise) {
    imagesBasePromise = ensureDisc("omnia-images").catch((err: unknown) => {
      imagesBasePromise = null;
      throw err;
    });
  }
  return imagesBasePromise;
}
export async function imagesInstalled(): Promise<boolean> {
  return !!(await vfsStat(discPath("omnia-images.iso")));
}

export interface Entry {
  id?: string;
  word?: string;
  title: string;
  label: string;
  bucket?: string;
  letter?: string;
}

export interface Section {
  key: string;
  label: string;
  hint: string;
  ensureIndex(): Promise<Entry[]>;
  search(q: string): Entry[];
  searchFull?(q: string): Promise<Entry[] | null>;
  browse(letter: string): Entry[];
  loadEntry(entry: Entry): Promise<{ title: string; html: string }>;
  resolveXref?(title: string): Entry | null;
  lookup?(raw: string): Promise<{ title: string; html: string } | null>;
}

// Entries whose title starts with `letter` ("#" = non-alphabetic). The
// indexes are pre-sorted alphabetically, so the slice stays in order.
function browseByLetter(index: Entry[] | null, letter: string): Entry[] {
  if (!index) return [];
  const L = letter.toLowerCase();
  const out: Entry[] = [];
  for (const e of index) {
    const c = (e.title[0] || "").toLowerCase();
    if (L === "#" ? !(c >= "a" && c <= "z") : c === L) out.push(e);
  }
  return out;
}

// Read a JSON file off the mounted disc (relPath like "encyclopedia/index.json").
// Shards are gzip-compressed on the disc (issue #297) to shrink download +
// at-rest size; readMaybeGzText sniffs the gzip magic and inflates transparently,
// so this also reads an older uncompressed (v1) disc unchanged.
async function fetchJson(relPath: string): Promise<unknown> {
  const base = await corpusBase();
  const blob = await readBlob(`${base}/${relPath}`);
  return parse(await readMaybeGzText(blob));
}

export function escapeHtml(t: string): string {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function makeEncyclopedia(): Section {
  let index: BucketEntry[] | null = null; // [{ id, title, bucket }]
  const shards = new Map<string, Promise<ArticleRow[]>>();

  // ── Full-text search (issue #287) ───────────────────────────────────
  // The inverted index ships on the disc under encyclopedia/fts/ (built by
  // scripts/omnia/build-fts-index.mjs). It's optional: older discs predate it,
  // so everything here degrades to "unavailable" rather than throwing.
  let ftsMeta: unknown; // undefined = unprobed; null = absent; object = present
  let docIds: string[] | null = null; // docNum → slug id (from fts/docs.json)
  let idToEntry: Map<string, Entry> | null = null; // slug id → index entry
  const ftsShards = new Map<string, Promise<PostingShard>>();

  async function ftsReady(): Promise<string[] | null> {
    if (ftsMeta === undefined) {
      try {
        ftsMeta = await fetchJson("encyclopedia/fts/meta.json");
        docIds = documentIds(await fetchJson("encyclopedia/fts/docs.json"));
      } catch {
        ftsMeta = null; // no full-text index on this disc
      }
    }
    return ftsMeta ? docIds : null;
  }
  function loadShard(key: string): Promise<PostingShard> {
    let pending = ftsShards.get(key);
    if (!pending) {
      pending = fetchJson(`encyclopedia/fts/${key}.json`)
        .then(postingShard)
        .catch(() => ({}));
      ftsShards.set(key, pending);
    }
    return pending;
  }

  return {
    key: "encyclopedia",
    label: "Encyclopedia",
    hint: "1911 Encyclopædia Britannica — type to search ~40,000 articles.",
    async ensureIndex() {
      if (!index) {
        try {
          index = bucketIndex(await fetchJson("encyclopedia/index.json")).map((e) => ({
            ...e,
            label: e.title,
          }));
        } catch {
          index = []; // corpus not built yet
        }
      }
      return index;
    },
    search(q) {
      if (!index) return [];
      if (!q) return index;
      const needle = q.toLowerCase();
      return index.filter((e) => e.title.toLowerCase().includes(needle));
    },
    // Full-text search over article bodies. Returns ranked index entries, or
    // null if the disc has no full-text index. `q` empty → no results (the
    // caller falls back to browse).
    async searchFull(q) {
      const ids = await ftsReady();
      if (!ids) return null;
      await this.ensureIndex();
      const entries = index;
      if (!entries) throw new Error("Encyclopedia index did not load");
      const docs = docIds;
      if (!docs) return [];
      if (!idToEntry) {
        idToEntry = new Map(entries.map((entry) => [entry.id, entry] as const));
      }
      const terms: string[] = queryTerms(q);
      if (!terms.length) return [];
      // Fetch exactly the shards the query terms live in, once each.
      const need: Map<string, unknown> = shardsForTerms(terms);
      const loaded = new Map<string, PostingShard>();
      await Promise.all([...need.keys()].map(async (k) => loaded.set(k, await loadShard(k))));
      const postingsFor = (term: string) => {
        const initial = term.charAt(0);
        const shard = loaded.get(initial >= "a" && initial <= "z" ? initial : "0");
        const arr = shard && shard[term];
        if (!arr) return undefined;
        return new Map(arr); // [docNum, tf] pairs
      };
      const titleOf = (docNum: number) => {
        const id = itemAt(ids, docNum);
        return id === undefined ? undefined : idToEntry?.get(id)?.title;
      };
      const ranked: number[] = rankDocs(terms, postingsFor, titleOf);
      const out: Entry[] = [];
      for (const docNum of ranked) {
        const id = itemAt(ids, docNum);
        if (id === undefined) continue;
        const e = idToEntry.get(id);
        if (e) out.push(e);
      }
      return out;
    },
    browse(letter) {
      return browseByLetter(index, letter);
    },
    async loadEntry(entry) {
      const bucket = entry.bucket;
      if (typeof bucket !== "string")
        throw new TypeError("Encyclopedia entry is missing its bucket");
      let pending = shards.get(bucket);
      if (!pending) {
        pending = fetchJson(`encyclopedia/${bucket}.json`).then(articles);
        shards.set(bucket, pending);
      }
      const arr = await pending;
      const art = arr.find((a) => a.id === entry.id);
      return { title: art?.title ?? entry.title, html: art?.html ?? "<p>(missing)</p>" };
    },
    // Resolve an in-article cross-reference (title) to an index entry.
    resolveXref(title) {
      if (!index) return null;
      const t = title.toLowerCase();
      return index.find((e) => e.title.toLowerCase() === t) ?? null;
    },
  };
}

function makeDictionary(): Section {
  let index: DictionaryEntry[] | null = null; // [{ word, letter }]
  const shards = new Map<string, Promise<{ word: string; def: string }[]>>();
  return {
    key: "dictionary",
    label: "Dictionary",
    hint: "Webster's Revised Unabridged Dictionary (1913) — type to look up a word.",
    async ensureIndex() {
      if (!index) {
        try {
          index = dictionaryIndex(await fetchJson("dictionary/index.json")).map((e) => ({
            ...e,
            label: e.word,
            title: e.word,
          }));
        } catch {
          index = []; // disc not installed / install cancelled
        }
      }
      return index;
    },
    search(q) {
      if (!index) return [];
      if (!q) return index;
      const needle = q.toLowerCase();
      // Prefix matches first (what a dictionary user expects), then contains.
      const pre: Entry[] = [];
      const sub: Entry[] = [];
      for (const e of index) {
        const w = e.word.toLowerCase();
        if (w.startsWith(needle)) pre.push(e);
        else if (w.includes(needle)) sub.push(e);
      }
      return pre.concat(sub);
    },
    browse(letter) {
      return browseByLetter(index, letter);
    },
    async loadEntry(entry) {
      const letter = entry.letter;
      const word = entry.word;
      if (typeof letter !== "string" || typeof word !== "string")
        throw new TypeError("Dictionary entry is missing its word or letter");
      let pending = shards.get(letter);
      if (!pending) {
        pending = fetchJson(`dictionary/${letter}.json`).then(definitions);
        shards.set(letter, pending);
      }
      const arr = await pending;
      const hits = arr.filter((d) => d.word === entry.word);
      const html = hits.map((d) => `<p class="omnia-defn">${escapeHtml(d.def)}</p>`).join("\n");
      return { title: word, html: html || "<p>(no definition)</p>" };
    },
    // Look up a bare word (case-insensitive) → { title, html } or null.
    // Used by the in-article double-click definition popover.
    async lookup(raw) {
      await this.ensureIndex();
      const w = raw.trim().toLowerCase();
      const entries = index;
      if (!entries) throw new Error("Dictionary index did not load");
      const hit = entries.find((e) => e.word.toLowerCase() === w);
      return hit ? this.loadEntry(hit) : null;
    },
  };
}

// Generic section over a prefix-bucketed corpus (index.json + <bucket>.json
// shards, each entry { id, title, html }) — shared by Encyclopedia-shaped
// sections. Dictionary is bespoke (letter shards keyed by word).
function makeBucketedSection(opts: {
  key: string;
  label: string;
  hint: string;
  dir: string;
}): Section {
  const { key, label, hint, dir } = opts;
  let index: BucketEntry[] | null = null;
  const shards = new Map<string, Promise<ArticleRow[]>>();
  return {
    key,
    label,
    hint,
    async ensureIndex() {
      if (!index) {
        try {
          index = bucketIndex(await fetchJson(`${dir}/index.json`)).map((e) => ({
            ...e,
            label: e.title,
          }));
        } catch {
          index = [];
        }
      }
      return index;
    },
    search(q) {
      if (!index) return [];
      if (!q) return index;
      const needle = q.toLowerCase();
      return index.filter((e) => e.title.toLowerCase().includes(needle));
    },
    browse(letter) {
      return browseByLetter(index, letter);
    },
    async loadEntry(entry) {
      const bucket = entry.bucket;
      if (typeof bucket !== "string") throw new TypeError("Corpus entry is missing its bucket");
      let pending = shards.get(bucket);
      if (!pending) {
        pending = fetchJson(`${dir}/${bucket}.json`).then(articles);
        shards.set(bucket, pending);
      }
      const arr = await pending;
      const art = arr.find((a) => a.id === entry.id);
      return { title: art?.title ?? entry.title, html: art?.html ?? "<p>(missing)</p>" };
    },
  };
}

export function buildSections(): Section[] {
  return [
    makeEncyclopedia(),
    makeDictionary(),
    makeBucketedSection({
      key: "thesaurus",
      label: "Thesaurus",
      hint: "Roget's Thesaurus (1911) — browse concepts and their synonyms.",
      dir: "thesaurus",
    }),
    makeBucketedSection({
      key: "quotations",
      label: "Quotations",
      hint: "Bartlett's Familiar Quotations — search for a phrase.",
      dir: "quotations",
    }),
    makeBucketedSection({
      key: "nations",
      label: "World Nations",
      hint: "CIA World Factbook — browse country profiles.",
      dir: "nations",
    }),
    makeBucketedSection({
      key: "cookbook",
      label: "Cookbook",
      hint: "The Boston Cooking-School Cook Book (1896) — search ~1,900 recipes.",
      dir: "cookbook",
    }),
    makeBucketedSection({
      key: "chronicle",
      label: "Chronicle",
      hint: "Hone's Every-Day Book (1826) — an anecdote and history for every day of the year.",
      dir: "chronicle",
    }),
  ];
}
