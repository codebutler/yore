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

const DATA = new URL("../../../data/omnia/", import.meta.url);
const MAX_RESULTS = 300;

async function fetchJson(path) {
  const res = await fetch(new URL(path, DATA));
  if (!res.ok) throw new Error(`omnia: ${path} → HTTP ${res.status}`);
  return res.json();
}

// ── Section modules ──────────────────────────────────────────────────
// Each: { key, label, ensureIndex() → entries[], search(q) → entries[],
//         loadEntry(entry) → { title, html } }. An entry is opaque to the
//         shell apart from a `.label` used for the list row.

function makeEncyclopedia() {
  let index = null; // [{ id, title, bucket }]
  const shards = new Map(); // bucket → Promise<[{id,title,html}]>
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
      if (!q) return index.slice(0, MAX_RESULTS);
      const needle = q.toLowerCase();
      const out = [];
      for (const e of index) {
        if (e.title.toLowerCase().includes(needle)) {
          out.push(e);
          if (out.length >= MAX_RESULTS) break;
        }
      }
      return out;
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
        index = (await fetchJson("dictionary/index.json")).map((e) => ({
          ...e,
          label: e.word,
          title: e.word,
        }));
      }
      return index;
    },
    search(q) {
      if (!index) return [];
      if (!q) return index.slice(0, MAX_RESULTS);
      const needle = q.toLowerCase();
      // Prefix matches first (what a dictionary user expects), then contains.
      const pre = [];
      const sub = [];
      for (const e of index) {
        const w = e.word.toLowerCase();
        if (w.startsWith(needle)) pre.push(e);
        else if (w.includes(needle)) sub.push(e);
        if (pre.length >= MAX_RESULTS) break;
      }
      return pre.concat(sub).slice(0, MAX_RESULTS);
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
  };
}

function escapeHtml(t) {
  return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function create() {
  const SECTIONS = [makeEncyclopedia(), makeDictionary()];
  const byKey = new Map(SECTIONS.map((s) => [s.key, s]));

  let root = null;
  let active = SECTIONS[0];
  let selectedId = null;
  let reqToken = 0; // guards against out-of-order async renders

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
  }
  function hide() {
    const w = omniaWin();
    if (w) hideWindowGroup(w);
  }

  function buildSidebar() {
    const sidebar = el("omnia-sidebar");
    sidebar.innerHTML = "";
    const section = document.createElement("cb-sidebar-section");
    section.setAttribute("header", "Library");
    for (const s of SECTIONS) {
      const item = document.createElement("cb-sidebar-item");
      item.setAttribute("value", s.key);
      if (s === active) item.setAttribute("active", "");
      item.textContent = s.label;
      section.appendChild(item);
    }
    sidebar.appendChild(section);
  }

  function renderList() {
    const list = el("omnia-list");
    const q = el("omnia-search").value.trim();
    const results = active.search(q);
    list.innerHTML = "";
    if (!results.length) {
      const hint = document.createElement("div");
      hint.className = "omnia-list-hint";
      hint.textContent = active.hint;
      list.appendChild(hint);
      setStatus(`${active.label}: ready`);
      return;
    }
    const frag = document.createDocumentFragment();
    for (const e of results) {
      const row = document.createElement("div");
      row.className = "omnia-list-item";
      row.textContent = e.label;
      row.dataset.id = e.id ?? e.word;
      if ((e.id ?? e.word) === selectedId) row.classList.add("is-selected");
      row.addEventListener("click", () => openEntry(e, row));
      frag.appendChild(row);
    }
    list.appendChild(frag);
    setStatus(
      `${results.length} result${results.length === 1 ? "" : "s"}${q ? ` for “${q}”` : ""}`,
    );
  }

  async function openEntry(entry, row) {
    selectedId = entry.id ?? entry.word;
    for (const r of el("omnia-list").querySelectorAll(".omnia-list-item")) {
      r.classList.toggle("is-selected", r === row);
    }
    const token = ++reqToken;
    const article = el("omnia-article");
    const empty = el("omnia-empty");
    const { title, html } = await active.loadEntry(entry);
    if (token !== reqToken) return; // superseded
    article.innerHTML = `<h1>${escapeHtml(title)}</h1>${html}`;
    article.hidden = false;
    empty.hidden = true;
    el("omnia-reader").scrollTop = 0;
  }

  // Click an in-article cross-reference → jump to that article.
  async function onReaderClick(e) {
    const a = e.target.closest("a[data-xref]");
    if (!a || active.key !== "encyclopedia") return;
    e.preventDefault();
    const entry = active.resolveXref?.(a.dataset.xref);
    if (!entry) return;
    el("omnia-search").value = "";
    await active.ensureIndex();
    renderList();
    openEntry(entry, null);
  }

  function setStatus(text) {
    const s = el("omnia-status");
    if (s) s.textContent = text;
  }

  async function selectSection(key) {
    active = byKey.get(key) ?? SECTIONS[0];
    selectedId = null;
    el("omnia-search").value = "";
    el("omnia-article").hidden = true;
    el("omnia-empty").hidden = false;
    setStatus(`Loading ${active.label}…`);
    await active.ensureIndex();
    renderList();
  }

  async function wireUp(win, contentRoot) {
    root = contentRoot;
    buildSidebar();
    el("omnia-sidebar").addEventListener("sidebar-change", (e) => {
      selectSection(/** @type {any} */ (e).detail.value);
    });
    el("omnia-search").addEventListener("input", renderList);
    el("omnia-reader").addEventListener("click", onReaderClick);
    setStatus("Loading…");
    await active.ensureIndex();
    renderList();
  }

  return { show, hide, isVisible };
}
