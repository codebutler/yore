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

  const encyclopedia = byKey.get("encyclopedia");

  let root = null;
  // The section the search box / results list act on. `mode` decides whether
  // the reader shows the Home landing or a section entry.
  let active = encyclopedia;
  let mode = "home"; // "home" | "section"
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
    mode = "section";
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

  // Reader-pane clicks: Home tiles/random, and in-article cross-references.
  async function onReaderClick(e) {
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
    openEntry(entry, null);
  }

  function setStatus(text) {
    const s = el("omnia-status");
    if (s) s.textContent = text;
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
    active = byKey.get(key) ?? SECTIONS[0];
    selectedId = null;
    el("omnia-search").value = "";
    el("omnia-article").hidden = true;
    el("omnia-empty").hidden = false;
    setStatus(`Loading ${active.label}…`);
    await active.ensureIndex();
    renderList();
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

  function teaser(html, n = 320) {
    const text = html
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return text.length > n ? text.slice(0, n).replace(/\s+\S*$/, "") + "…" : text;
  }

  async function renderHome() {
    buildSidebar();
    el("omnia-empty").hidden = true;
    el("omnia-list").innerHTML =
      '<div class="omnia-list-hint">Search above, pick a section, or read the Article of the Day.</div>';
    const article = el("omnia-article");
    article.hidden = false;
    article.scrollTop = 0;

    const idx = await encyclopedia.ensureIndex();
    let featured = "";
    if (idx.length) {
      const pick = pickOfTheDay(idx);
      const { title, html } = await encyclopedia.loadEntry(pick);
      featured = `
        <div class="omnia-home-card" data-xref="${escapeHtml(pick.title)}">
          <div class="omnia-home-kicker">Article of the Day</div>
          <h2>${escapeHtml(title)}</h2>
          <p>${escapeHtml(teaser(html))}</p>
          <span class="omnia-home-more">Read article →</span>
        </div>`;
    }

    article.innerHTML = `
      <div class="omnia-home">
        <h1 class="omnia-home-title">Omnia</h1>
        <p class="omnia-home-tagline">A multimedia reference library — entirely offline.</p>
        ${featured}
        <div class="omnia-home-shelf">
          <button class="omnia-home-tile" data-section="encyclopedia">
            <strong>Encyclopedia</strong>
            <small>1911 Encyclopædia Britannica · ${idx.length.toLocaleString()} articles</small>
          </button>
          <button class="omnia-home-tile" data-section="dictionary">
            <strong>Dictionary</strong>
            <small>Webster's Revised Unabridged · 1913</small>
          </button>
          <button class="omnia-home-tile" data-random>
            <strong>Surprise me</strong>
            <small>Jump to a random article</small>
          </button>
        </div>
      </div>`;
    setStatus("Home");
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
    openEntry(pick, null);
  }

  async function wireUp(win, contentRoot) {
    root = contentRoot;
    buildSidebar();
    el("omnia-sidebar").addEventListener("sidebar-change", (e) => {
      selectSection(/** @type {any} */ (e).detail.value);
    });
    el("omnia-search").addEventListener("input", () => {
      // Typing from Home drops into the Encyclopedia search.
      if (mode === "home") {
        if (!el("omnia-search").value.trim()) return;
        mode = "section";
        active = encyclopedia;
        el("omnia-article").hidden = true;
        el("omnia-empty").hidden = false;
        buildSidebar();
      }
      renderList();
    });
    el("omnia-reader").addEventListener("click", onReaderClick);
    setStatus("Loading…");
    await renderHome();
  }

  return { show, hide, isVisible };
}
