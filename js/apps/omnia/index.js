// Omnia — a multimedia reference library: a desktop-metaphor take on the
// 90s reference CD-ROM. All content is public-domain, vendored as JSON
// under data/omnia/ and fetched via relative URLs — the app never reaches
// the network (the ingest scripts in scripts/omnia/ do, at build time).
//
// Three-pane layout: a sections sidebar (Encyclopedia, Dictionary, …), a
// results list filtered by the search box, and a reading pane. Each
// "section" is a small module with an index loader, a per-entry loader,
// and a search filter, so adding World Nations / Thesaurus / etc. later
// is just another entry in SECTIONS.

import { importCss } from "../../css-import.js";
const styleSheet = importCss(import.meta.url, "./style.css");

import { mountWindow, getSingletonWindow } from "../../app-mount.js";
import { showWindowGroup, hideWindowGroup } from "../../window-actions.js";
import { loadTemplate } from "../../template-loader.js";
import { now } from "../../time.js";
import { tooltip } from "../../tooltip.js";
import { createVirtualList } from "../../components/virtual-list.js";
import { ensureDisc, CancelError } from "../../packages/install.js";
import { readMaybeGzText } from "../../packages/gz.js";
import { readBlob, readURL, stat as vfsStat } from "../../vfs/index.js";
import { queryTerms, shardsForTerms, rankDocs } from "../../omnia/fts.js";

const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ", "#"];

// The Omnia corpus ships as an on-demand disc package (issue #288): the heavy
// content lives on R2, not in the repo. ensureDisc("omnia") installs it on
// first use (the Setup wizard) and mounts it read-only at
// "/Discs/Omnia Reference"; thereafter it's instant + offline. Every section
// read goes through the mounted volume via the VFS.
const ISO_PATH = "/Home/Library/Discs/omnia.iso";

let basePromise = null;
function corpusBase() {
  if (!basePromise) {
    basePromise = ensureDisc("omnia").catch((err) => {
      basePromise = null; // don't cache a cancel/failure — allow a later retry
      throw err;
    });
  }
  return basePromise;
}

// Is the disc already installed? Lets Home surface the Article of the Day
// only when it won't trigger the Setup wizard on launch.
async function corpusInstalled() {
  return !!(await vfsStat(ISO_PATH));
}

// The EB1911 plate scans ship as a SECOND, optional disc (#291) — image-heavy,
// so the user opts into it. The reader resolves a figure's <img> only when this
// disc is already installed; otherwise it offers a one-click install. Mirrors
// corpusBase/corpusInstalled but for "omnia-images".
const IMAGES_ISO_PATH = "/Home/Library/Discs/omnia-images.iso";
let imagesBasePromise = null;
function imagesBase() {
  if (!imagesBasePromise) {
    imagesBasePromise = ensureDisc("omnia-images").catch((err) => {
      imagesBasePromise = null;
      throw err;
    });
  }
  return imagesBasePromise;
}
async function imagesInstalled() {
  return !!(await vfsStat(IMAGES_ISO_PATH));
}

// Entries whose title starts with `letter` ("#" = non-alphabetic). The
// indexes are pre-sorted alphabetically, so the slice stays in order.
function browseByLetter(index, letter) {
  if (!index) return [];
  const L = letter.toLowerCase();
  const out = [];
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
async function fetchJson(relPath) {
  const base = await corpusBase();
  const blob = await readBlob(`${base}/${relPath}`);
  return JSON.parse(await readMaybeGzText(blob));
}

// ── Section modules ──────────────────────────────────────────────────
// Each: { key, label, ensureIndex() → entries[], search(q) → entries[],
//         loadEntry(entry) → { title, html } }. An entry is opaque to the
//         shell apart from a `.label` used for the list row.

function makeEncyclopedia() {
  let index = null; // [{ id, title, bucket }]
  const shards = new Map(); // bucket → Promise<[{id,title,html}]>

  // ── Full-text search (issue #287) ───────────────────────────────────
  // The inverted index ships on the disc under encyclopedia/fts/ (built by
  // scripts/omnia/build-fts-index.mjs). It's optional: older discs predate it,
  // so everything here degrades to "unavailable" rather than throwing.
  let ftsMeta; // undefined = unprobed; null = absent; object = present
  let docIds = null; // docNum → slug id (from fts/docs.json)
  let idToEntry = null; // slug id → index entry (built lazily for title lookup)
  const ftsShards = new Map(); // shardKey → Promise<{ token: [[docNum,tf],…] }>

  async function ftsReady() {
    if (ftsMeta === undefined) {
      try {
        ftsMeta = await fetchJson("encyclopedia/fts/meta.json");
        docIds = await fetchJson("encyclopedia/fts/docs.json");
      } catch {
        ftsMeta = null; // no full-text index on this disc
      }
    }
    return !!ftsMeta;
  }
  function loadShard(key) {
    if (!ftsShards.has(key)) {
      ftsShards.set(
        key,
        fetchJson(`encyclopedia/fts/${key}.json`).catch(() => ({})),
      );
    }
    return ftsShards.get(key);
  }

  return {
    key: "encyclopedia",
    label: "Encyclopedia",
    hint: "1911 Encyclopædia Britannica — type to search ~40,000 articles.",
    async ensureIndex() {
      if (!index) {
        try {
          index = (await fetchJson("encyclopedia/index.json")).map((e) => ({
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
      if (!(await ftsReady())) return null;
      await this.ensureIndex();
      if (!idToEntry) idToEntry = new Map(index.map((e) => [e.id, e]));
      const terms = queryTerms(q);
      if (!terms.length) return [];
      // Fetch exactly the shards the query terms live in, once each.
      const need = shardsForTerms(terms);
      const loaded = new Map();
      await Promise.all([...need.keys()].map(async (k) => loaded.set(k, await loadShard(k))));
      const postingsFor = (term) => {
        const shard = loaded.get(term[0] >= "a" && term[0] <= "z" ? term[0] : "0");
        const arr = shard && shard[term];
        if (!arr) return undefined;
        return new Map(arr); // [docNum, tf] pairs
      };
      const titleOf = (docNum) => idToEntry.get(docIds[docNum])?.title;
      const ranked = rankDocs(terms, postingsFor, titleOf);
      const out = [];
      for (const docNum of ranked) {
        const e = idToEntry.get(docIds[docNum]);
        if (e) out.push(e);
      }
      return out;
    },
    browse(letter) {
      return browseByLetter(index, letter);
    },
    async loadEntry(entry) {
      if (!shards.has(entry.bucket)) {
        shards.set(entry.bucket, fetchJson(`encyclopedia/${entry.bucket}.json`));
      }
      const arr = await shards.get(entry.bucket);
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

function makeDictionary() {
  let index = null; // [{ word, letter }]
  const shards = new Map(); // letter → Promise<[{word,def}]>
  return {
    key: "dictionary",
    label: "Dictionary",
    hint: "Webster's Revised Unabridged Dictionary (1913) — type to look up a word.",
    async ensureIndex() {
      if (!index) {
        try {
          index = (await fetchJson("dictionary/index.json")).map((e) => ({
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
      const pre = [];
      const sub = [];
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
      if (!shards.has(entry.letter)) {
        shards.set(entry.letter, fetchJson(`dictionary/${entry.letter}.json`));
      }
      const arr = await shards.get(entry.letter);
      const hits = arr.filter((d) => d.word === entry.word);
      const html = hits.map((d) => `<p class="omnia-defn">${escapeHtml(d.def)}</p>`).join("\n");
      return { title: entry.word, html: html || "<p>(no definition)</p>" };
    },
    // Look up a bare word (case-insensitive) → { title, html } or null.
    // Used by the in-article double-click definition popover.
    async lookup(raw) {
      await this.ensureIndex();
      const w = raw.trim().toLowerCase();
      const hit = index.find((e) => e.word.toLowerCase() === w);
      return hit ? this.loadEntry(hit) : null;
    },
  };
}

// Generic section over a prefix-bucketed corpus (index.json + <bucket>.json
// shards, each entry { id, title, html }) — shared by Encyclopedia-shaped
// sections. Dictionary is bespoke (letter shards keyed by word).
function makeBucketedSection({ key, label, hint, dir }) {
  let index = null;
  const shards = new Map();
  return {
    key,
    label,
    hint,
    async ensureIndex() {
      if (!index) {
        try {
          index = (await fetchJson(`${dir}/index.json`)).map((e) => ({ ...e, label: e.title }));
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
      if (!shards.has(entry.bucket)) {
        shards.set(entry.bucket, fetchJson(`${dir}/${entry.bucket}.json`));
      }
      const arr = await shards.get(entry.bucket);
      const art = arr.find((a) => a.id === entry.id);
      return { title: art?.title ?? entry.title, html: art?.html ?? "<p>(missing)</p>" };
    },
  };
}

function escapeHtml(t) {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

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

export function create() {
  const SECTIONS = [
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
      key: "anatomy",
      label: "Human Body",
      hint: "Gray's Anatomy of the Human Body (1918) — browse anatomical sections.",
      dir: "anatomy",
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
  const byKey = new Map(SECTIONS.map((s) => [s.key, s]));

  const encyclopedia = byKey.get("encyclopedia");

  let root = null;
  // The section the search box / results list act on. `mode` decides whether
  // the reader shows the Home landing or a section entry.
  let active = encyclopedia;
  let mode = "home"; // "home" | "section"
  let selectedId = null;
  let reqToken = 0; // guards against out-of-order async renders
  let activeLetter = "A"; // which letter the browse list is showing
  let vlist = null; // virtualized results list
  let searchMode = "titles"; // "titles" | "fulltext" (encyclopedia only)
  let listToken = 0; // guards async (full-text) list renders

  // Browser-style navigation history. A view is { type:"home" },
  // { type:"section", key } or { type:"entry", sectionKey, entry }. User
  // actions record a view; Back/Forward replay one without re-recording
  // (guarded by `restoring`).
  const history = [];
  let hIndex = -1;
  let restoring = false;

  function el(id) {
    return root?.getElementById(id) ?? root?.querySelector(`#${id}`);
  }

  function omniaWin() {
    return getSingletonWindow("omnia");
  }
  function isVisible() {
    const w = omniaWin();
    return !!(w && !w.classList.contains("minimized"));
  }

  async function show() {
    const win = await mountWindow({
      app: "omnia",
      title: "Omnia",
      singleton: true,
      width: 820,
      height: 560,
      styles: [styleSheet],
      body: () => loadTemplate("js/apps/omnia/template.html", "tpl-omnia"),
      setup: wireUp,
    });
    showWindowGroup(win);
    // Install the corpus disc on launch rather than deferring to the first
    // click. Once it's mounted, re-render Home so the Article of the Day
    // appears. A user cancel (CancelError) is expected — leave the splash as
    // the offline "Contents" view; a later action retries via corpusBase().
    corpusBase().then(
      () => {
        if (isVisible() && mode === "home") renderHome();
      },
      (err) => {
        if (!(err instanceof CancelError)) console.error(err);
      },
    );
  }
  function hide() {
    const w = omniaWin();
    if (w) hideWindowGroup(w);
  }

  function buildSidebar() {
    const sidebar = el("omnia-sidebar");
    sidebar.innerHTML = "";

    const top = document.createElement("cb-sidebar-section");
    const homeItem = document.createElement("cb-sidebar-item");
    homeItem.setAttribute("value", "home");
    if (mode === "home") homeItem.setAttribute("active", "");
    homeItem.textContent = "Home";
    top.appendChild(homeItem);
    sidebar.appendChild(top);

    const section = document.createElement("cb-sidebar-section");
    section.setAttribute("header", "Library");
    for (const s of SECTIONS) {
      const item = document.createElement("cb-sidebar-item");
      item.setAttribute("value", s.key);
      if (mode === "section" && s === active) item.setAttribute("active", "");
      item.textContent = s.label;
      section.appendChild(item);
    }
    sidebar.appendChild(section);
  }

  // The A–Z (+ '#') jump strip. Browsing a letter shows ALL of its entries
  // (the list is virtualized, so size is a non-issue) — this is what fixes
  // "I only see A's": the empty-query list used to be the first 300 entries.
  function buildLetters() {
    const strip = el("omnia-letters");
    strip.innerHTML = "";
    for (const L of LETTERS) {
      const b = document.createElement("button");
      b.className = "omnia-letter";
      b.textContent = L;
      b.dataset.letter = L;
      b.addEventListener("click", () => {
        el("omnia-search").value = "";
        activeLetter = L;
        renderList();
      });
      strip.appendChild(b);
    }
  }

  function updateLetters(searching) {
    for (const b of el("omnia-letters").querySelectorAll(".omnia-letter")) {
      b.classList.toggle("is-selected", !searching && b.dataset.letter === activeLetter);
    }
  }

  function rowEl(entry) {
    const row = document.createElement("div");
    row.className = "omnia-list-item";
    row.textContent = entry.label;
    if ((entry.id ?? entry.word) === selectedId) row.classList.add("is-selected");
    row.addEventListener("click", () => openEntry(entry));
    return row;
  }

  // Whether the active section supports the full-text toggle (encyclopedia
  // only for now — issue #287 lands it on the Encyclopedia first).
  function supportsFullText() {
    return active === encyclopedia;
  }

  // Show/sync the Titles ↔ Full text scope toggle for the active section.
  function updateScope() {
    const scope = el("omnia-scope");
    if (!scope) return;
    scope.hidden = !supportsFullText();
    for (const b of scope.querySelectorAll(".omnia-scope-btn")) {
      b.classList.toggle("is-selected", b.dataset.scope === searchMode);
    }
  }

  async function renderList() {
    const q = el("omnia-search").value.trim();
    updateScope();
    updateLetters(!!q);
    const fullText = !!q && supportsFullText() && searchMode === "fulltext";
    const hint = el("omnia-list-hint");
    const token = ++listToken;

    let results;
    if (fullText) {
      setStatus(`Searching full text for “${q}”…`);
      const r = await active.searchFull(q);
      if (token !== listToken) return; // superseded by a newer keystroke
      if (r === null) {
        // This disc predates the full-text index — fall back to titles and
        // tell the user why.
        searchMode = "titles";
        updateScope();
        results = active.search(q);
        hint.hidden = results.length > 0;
        hint.textContent = "Full-text index isn’t on this disc — searching titles.";
        vlist.setItems(results);
        setStatus(`${results.length.toLocaleString()} title matches for “${q}”`);
        return;
      }
      results = r;
    } else {
      results = q ? active.search(q) : active.browse(activeLetter);
    }
    if (token !== listToken) return;

    vlist.setItems(results);
    hint.hidden = results.length > 0;
    hint.textContent = q
      ? fullText
        ? `No articles mention “${q}”.`
        : `No results for “${q}”.`
      : active.hint;
    setStatus(
      results.length
        ? fullText
          ? `${results.length.toLocaleString()} article${
              results.length === 1 ? "" : "s"
            } mention “${q}”`
          : `${results.length.toLocaleString()} ${q ? "result" : "article"}${
              results.length === 1 ? "" : "s"
            }${q ? ` for “${q}”` : ` under ${activeLetter}`}`
        : `${active.label}: ready`,
    );
  }

  async function openEntry(entry) {
    mode = "section";
    el("omnia-main").classList.remove("is-home");
    selectedId = entry.id ?? entry.word;
    vlist?.refresh();
    const token = ++reqToken;
    const article = el("omnia-article");
    const empty = el("omnia-empty");
    const { title, html } = await active.loadEntry(entry);
    if (token !== reqToken) return; // superseded
    article.innerHTML = `<h1>${escapeHtml(title)}</h1>${html}`;
    article.hidden = false;
    empty.hidden = true;
    el("omnia-reader").scrollTop = 0;
    recordView({ type: "entry", sectionKey: active.key, entry });
    hydrateFigures(article, token);
    hydrateNationMedia(article, token);
  }

  // World Nations profiles (#291) carry a flag + locator map that live on the
  // MAIN Omnia disc at /nations-media/. Resolve each <img data-omnia-nation>
  // off the mounted volume; hide any asset that isn't on this disc (e.g. a map
  // when the disc was built flags-only) so the header stays tidy.
  async function hydrateNationMedia(article, token) {
    const imgs = [...article.querySelectorAll("img[data-omnia-nation]")];
    if (!imgs.length) return;
    let base;
    try {
      base = await corpusBase();
    } catch {
      return; // install cancelled mid-flight
    }
    if (token !== reqToken) return;
    for (const img of imgs) {
      readURL(`${base}/nations-media/${img.dataset.omniaNation}`)
        .then((url) => {
          if (token === reqToken && url) img.src = url;
          else img.remove();
        })
        .catch(() => img.remove());
    }
  }

  // Resolve a rendered article's <figure>/<img data-omnia-img> plates against
  // the optional "Omnia Images" disc (#291/#323). When the disc is installed,
  // each img gets an object URL off the mounted volume; otherwise the figures
  // show their captions only and a one-click banner offers to install the disc.
  // The plates live under "<section-key>/" on the disc (encyclopedia/, anatomy/
  // …), so resolve against the active section's dir — snapshotted up front
  // since the async resolves outlive the call.
  // Mark a figure as having no image bytes. When the disc IS installed, the
  // plate is genuinely absent (a Commons 404 a fresh disc still won't carry, or
  // disc/corpus drift) — say so inline, so an installed-but-empty figure reads
  // as "not on this disc" rather than a silent blank. When the disc is NOT
  // installed, the install CTA already explains it, so just collapse the <img>.
  function markFigureMissing(img, installed) {
    const fig = img.closest(".omnia-fig");
    if (!fig) return;
    fig.classList.add("omnia-fig-missing");
    if (installed && !fig.querySelector(".omnia-fig-note")) {
      const note = document.createElement("div");
      note.className = "omnia-fig-note";
      note.textContent = "Figure not available on this disc.";
      fig.appendChild(note);
    }
  }

  async function hydrateFigures(article, token) {
    const imgs = [...article.querySelectorAll("img[data-omnia-img]")];
    if (!imgs.length) return;
    const dir = active.key;
    if (await imagesInstalled()) {
      let base;
      try {
        base = await imagesBase();
      } catch {
        return; // install cancelled mid-flight
      }
      if (token !== reqToken) return;
      article.querySelector(".omnia-fig-cta")?.remove(); // drop the install banner if present
      for (const img of imgs) {
        const name = img.dataset.omniaImg;
        readURL(`${base}/${dir}/${name}`)
          .then((url) => {
            if (token === reqToken && url) {
              img.src = url;
              // Clear a "missing" mark/note left by an earlier no-disc render
              // (the Install-figures flow re-hydrates the same figures in place).
              const fig = img.closest(".omnia-fig");
              fig?.classList.remove("omnia-fig-missing");
              fig?.querySelector(".omnia-fig-note")?.remove();
            } else markFigureMissing(img, true);
          })
          .catch(() => markFigureMissing(img, true));
      }
      return;
    }
    // Not installed: collapse the broken <img>s and offer to install.
    for (const img of imgs) markFigureMissing(img, false);
    const banner = document.createElement("div");
    banner.className = "omnia-fig-cta";
    const n = imgs.length;
    banner.innerHTML = `<span>${n} figure${n === 1 ? "" : "s"} available on the Omnia Images disc.</span>`;
    const btn = document.createElement("button");
    btn.textContent = "Install figures";
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      btn.textContent = "Installing…";
      try {
        await imagesBase();
      } catch (err) {
        if (err instanceof CancelError) {
          btn.disabled = false;
          btn.textContent = "Install figures";
          return;
        }
        btn.textContent = "Install failed";
        return;
      }
      if (token === reqToken) hydrateFigures(article, token);
    });
    banner.appendChild(btn);
    // Place the banner just before the first figure. insertBefore requires the
    // reference node to be a DIRECT child of `article`, but a rendered figure is
    // usually nested inside a block from the markdown — so walk up to its
    // top-level ancestor (and fall back to appending if there isn't one).
    const firstFig = article.querySelector(".omnia-fig");
    let ref = firstFig;
    while (ref && ref.parentNode !== article) ref = ref.parentNode;
    article.insertBefore(banner, ref ?? null);
  }

  // Reader-pane clicks: Home tiles/random, and in-article cross-references.
  async function onReaderClick(e) {
    if (e.target.closest(".omnia-defn-pop")) return; // clicks inside the popover
    closeDefnPopover();
    const tile = e.target.closest("[data-section]");
    if (tile) {
      selectSection(tile.dataset.section);
      return;
    }
    if (e.target.closest("[data-random]")) {
      openRandom();
      return;
    }
    const x = e.target.closest("[data-xref]");
    if (!x) return;
    e.preventDefault();
    await encyclopedia.ensureIndex();
    const entry = encyclopedia.resolveXref(x.dataset.xref);
    if (!entry) return;
    mode = "section";
    active = encyclopedia;
    el("omnia-search").value = "";
    buildSidebar();
    renderList();
    openEntry(entry);
  }

  // ── In-article dictionary popover ────────────────────────────────────
  // Double-click a word in any article → Webster's 1913 definition in a
  // small floating card. Reuses the Dictionary section's lookup().
  function closeDefnPopover() {
    root?.querySelector(".omnia-defn-pop")?.remove();
  }

  // The word at a point, expanded from the caret position. More reliable
  // than reading the selection (and works headless), and pierces the shadow.
  function wordAtPoint(x, y) {
    const range = document.caretRangeFromPoint?.(x, y);
    if (!range || range.startContainer.nodeType !== Node.TEXT_NODE) return "";
    const text = range.startContainer.textContent ?? "";
    const isW = (c) => c && /[A-Za-z'-]/.test(c);
    let s = range.startOffset;
    let end = s;
    while (s > 0 && isW(text[s - 1])) s--;
    while (end < text.length && isW(text[end])) end++;
    return text.slice(s, end).replace(/^['-]+|['-]+$/g, "");
  }

  async function onReaderDblClick(e) {
    if (mode !== "section") return; // not on the Home splash
    let word = wordAtPoint(e.clientX, e.clientY);
    if (!word) {
      const sel = root.getSelection ? root.getSelection() : window.getSelection();
      word = (sel?.toString() || "").trim();
    }
    if (!/^[A-Za-z][A-Za-z'-]{1,30}$/.test(word)) return;
    const res = await byKey.get("dictionary").lookup(word);
    closeDefnPopover();
    const pop = document.createElement("div");
    pop.className = "omnia-defn-pop";
    pop.innerHTML = `<div class="omnia-defn-pop-word">${escapeHtml(word)}</div>${
      res ? res.html : `<p class="omnia-defn">Not in Webster's 1913.</p>`
    }`;
    root.querySelector(".omnia-reader").appendChild(pop);
    // Clamp to the window viewport.
    const w = 280;
    const x = Math.min(e.clientX, window.innerWidth - w - 12);
    pop.style.left = `${Math.max(8, x)}px`;
    pop.style.top = `${e.clientY + 14}px`;
    pop.style.width = `${w}px`;
  }

  function setStatus(text) {
    const s = el("omnia-status");
    if (s) s.textContent = text;
  }

  // ── Navigation history ───────────────────────────────────────────────
  function recordView(view) {
    if (restoring) return;
    // Collapse consecutive duplicates (e.g. Home → Home).
    const top = history[hIndex];
    if (top && top.type === view.type && top.type === "home") return;
    history.length = hIndex + 1; // drop any forward entries
    history.push(view);
    hIndex = history.length - 1;
    updateNavButtons();
  }

  function updateNavButtons() {
    const back = el("omnia-back");
    const fwd = el("omnia-fwd");
    if (back) back.disabled = hIndex <= 0;
    if (fwd) fwd.disabled = hIndex >= history.length - 1;
  }

  async function applyView(view) {
    if (view.type === "home") {
      await renderHome();
    } else if (view.type === "section") {
      await selectSection(view.key);
    } else if (view.type === "entry") {
      mode = "section";
      el("omnia-main").classList.remove("is-home");
      active = byKey.get(view.sectionKey) ?? encyclopedia;
      el("omnia-search").value = "";
      await active.ensureIndex();
      buildSidebar();
      renderList();
      await openEntry(view.entry);
    }
  }

  async function go(delta) {
    const next = hIndex + delta;
    if (next < 0 || next >= history.length) return;
    hIndex = next;
    restoring = true;
    try {
      await applyView(history[hIndex]);
    } finally {
      restoring = false;
    }
    updateNavButtons();
  }

  async function selectSection(key) {
    if (key === "home") {
      mode = "home";
      selectedId = null;
      el("omnia-search").value = "";
      await renderHome();
      return;
    }
    mode = "section";
    el("omnia-main").classList.remove("is-home");
    active = byKey.get(key) ?? SECTIONS[0];
    selectedId = null;
    searchMode = "titles";
    el("omnia-search").value = "";
    el("omnia-article").hidden = true;
    el("omnia-empty").hidden = false;
    buildSidebar();
    setStatus(`Loading ${active.label}…`);
    await active.ensureIndex();
    renderList();
    recordView({ type: "section", key: active.key });
  }

  // Deterministic "Article of the Day": same article for everyone on a given
  // calendar day, derived from the date so it rotates without storing state.
  function pickOfTheDay(list) {
    const d = new Date(now());
    const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
    let h = 0;
    for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0;
    return list[h % list.length];
  }

  async function renderHome() {
    buildSidebar();
    mode = "home";
    el("omnia-main").classList.add("is-home");
    el("omnia-empty").hidden = true;
    const article = el("omnia-article");
    article.hidden = false;
    article.scrollTop = 0;

    // Don't trigger the Setup wizard from the Contents splash — only surface
    // the Article of the Day if the disc is already installed.
    const idx = (await corpusInstalled()) ? await encyclopedia.ensureIndex() : [];
    const aotd = idx.length ? pickOfTheDay(idx) : null;

    // Encarta-style "Contents" splash: serif wordmark + edition mark, a faint
    // engraving-style backdrop, and a column of bold-label / italic-descriptor
    // links. The art is line-only and inherits the fg token so it adapts to
    // light/dark instead of hard-coding the sepia parchment palette.
    article.innerHTML = `
      <div class="omnia-splash">
        ${SPLASH_ART}
        <header class="omnia-splash-head">
          <div class="omnia-wordmark">OMNIA<span class="omnia-edition">1911</span></div>
          <div class="omnia-subtitle">encyclopedia</div>
        </header>
        <nav class="omnia-contents">
          <a class="omnia-link" data-section="encyclopedia">
            <strong>encyclopedia articles</strong>
            <em>find and view ${idx.length.toLocaleString()} articles</em>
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
    setStatus("Contents");
    recordView({ type: "home" });
  }

  async function openRandom() {
    const idx = await encyclopedia.ensureIndex();
    if (!idx.length) return;
    const pick = idx[Math.floor(Math.random() * idx.length)];
    mode = "section";
    active = encyclopedia;
    el("omnia-search").value = "";
    buildSidebar();
    renderList();
    openEntry(pick);
  }

  async function wireUp(win, contentRoot) {
    root = contentRoot;
    buildSidebar();
    buildLetters();
    vlist = createVirtualList(el("omnia-scroll"), { estimateSize: 26, renderRow: rowEl });
    el("omnia-sidebar").addEventListener("sidebar-change", (e) => {
      selectSection(/** @type {any} */ (e).detail.value);
    });
    el("omnia-search").addEventListener("input", () => {
      // Typing from Home drops into the Encyclopedia search.
      if (mode === "home") {
        if (!el("omnia-search").value.trim()) return;
        mode = "section";
        el("omnia-main").classList.remove("is-home");
        active = encyclopedia;
        el("omnia-article").hidden = true;
        el("omnia-empty").hidden = false;
        buildSidebar();
      }
      renderList();
    });
    el("omnia-scope").addEventListener("click", (e) => {
      const btn = e.target.closest(".omnia-scope-btn");
      if (!btn || btn.dataset.scope === searchMode) return;
      searchMode = btn.dataset.scope;
      renderList();
    });
    el("omnia-reader").addEventListener("click", onReaderClick);
    el("omnia-reader").addEventListener("dblclick", onReaderDblClick);

    const back = el("omnia-back");
    const fwd = el("omnia-fwd");
    const homeBtn = el("omnia-home");
    tooltip(back, "Back (Alt+←)");
    tooltip(fwd, "Forward (Alt+→)");
    tooltip(homeBtn, "Home (Alt+Home)");
    back.addEventListener("click", () => go(-1));
    fwd.addEventListener("click", () => go(1));
    const goHome = () => {
      if (mode !== "home") selectSection("home");
    };
    homeBtn.addEventListener("click", goHome);

    // Keyboard navigation. Alt+←/→ walk history; Alt+Home returns to
    // Contents; Escape dismisses the definition popover.
    win.setKeyHandler((e) => {
      if (e.key === "Escape" && root.querySelector(".omnia-defn-pop")) {
        closeDefnPopover();
        return true;
      }
      if (!e.altKey || e.ctrlKey || e.metaKey) return false;
      if (e.key === "ArrowLeft") {
        go(-1);
        return true;
      }
      if (e.key === "ArrowRight") {
        go(1);
        return true;
      }
      if (e.key === "Home") {
        goHome();
        return true;
      }
      return false;
    });

    setStatus("Loading…");
    await renderHome();
  }

  return { show, hide, isVisible };
}
