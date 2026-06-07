// Glyphs — a Character Map–style browser for every vendored icon set (the four
// packs + pc/ custom + dotto emoji). A left Sidebar lists the sets (grouped, with
// counts); a search filters by filename; the grid shows each glyph as a tile
// (mono sets via the Icon mask + currentColor so they pick up the theme; the
// multi-colour cursors + dotto emoji as raw <img>). Click a tile to select it —
// the (selectable) statusbar shows the set, filename, and, for dotto, the emoji
// character + its codepoints, and for Noun Project, the required CC-BY credit.
//
// Data comes from pc-os/icons (the build-time manifest / attribution / emoji map,
// read host-side — a compartment can't fetch). Matches v1 legacy/apps/glyphs.
// Defaults to the "All" view (matching v1's initial state), rendering every set's
// tiles directly. DEFERRED (backlog-gated): the upstream source HYPERLINK in the
// statusbar (a compartment has no external-navigation cap — the set label shows as
// text); arrow-key grid navigation; lazy tile hydration (v1's IntersectionObserver —
// v2 renders all ~2374 tiles eagerly, so the "All" view is heavier than v1's lazy one).
import { Window, Box, Text, Icon, Image, Input, Statusbar, Sidebar, SidebarSection, SidebarItem, Empty } from "pc-ui";
import { createSignal } from "solid";
import type { StyleObject, ElementSpec, BoxHandle } from "pc-ui";
import { manifest as loadManifest, attribution as loadAttribution, emojiMap as loadEmoji } from "pc-os/icons";
import type { IconManifest, Attribution } from "pc-os/icons";
import { timeout } from "pc-os/time";

interface IconSet {
  id: string;
  label: string;
  dir: string;
  root?: string;
  mono: boolean;
  source?: string;
}
const SETS: IconSet[] = [
  { id: "pixelarticons", label: "Pixelarticons v2", dir: "pixelarticons", mono: true, source: "https://pixelarticons.com/" },
  { id: "pixelarticons-v1", label: "Pixelarticons v1", dir: "pixelarticons/v1", mono: true },
  { id: "pixelarticons-cursors", label: "Pixelarticons Cursors", dir: "pixelarticons/svg", root: "img/cursors/", mono: false },
  { id: "hackernoon-regular", label: "HackerNoon Reg.", dir: "hackernoon/regular", mono: true },
  { id: "hackernoon-solid", label: "HackerNoon Solid", dir: "hackernoon/solid", mono: true },
  { id: "hackernoon-brands", label: "HackerNoon Brands", dir: "hackernoon/brands", mono: true },
  { id: "hackernoon-purcats", label: "HackerNoon Purcats", dir: "hackernoon/purcats", mono: true },
  { id: "noun-project", label: "Noun Project", dir: "noun-project", mono: true },
  { id: "pc", label: "Custom", dir: "pc", mono: true },
  { id: "dotto", label: "Dotto Emoji", dir: "dotto", mono: false },
];
const SET_BY_ID: Record<string, IconSet> = Object.fromEntries(SETS.map((s) => [s.id, s]));
const ALL = "all";

const SIDEBAR_GROUPS: { header: string | null; items: { id: string; label: string }[] }[] = [
  { header: null, items: [{ id: ALL, label: "All" }] },
  { header: "Pixelarticons", items: [{ id: "pixelarticons-v1", label: "Icons v1" }, { id: "pixelarticons", label: "Icons v2" }, { id: "pixelarticons-cursors", label: "Cursors" }] },
  { header: "HackerNoon", items: [{ id: "hackernoon-regular", label: "Regular" }, { id: "hackernoon-solid", label: "Solid" }, { id: "hackernoon-brands", label: "Brands" }, { id: "hackernoon-purcats", label: "Purcats" }] },
  { header: "Other", items: [{ id: "noun-project", label: "Noun Project" }, { id: "pc", label: "Custom" }, { id: "dotto", label: "Dotto Emoji" }] },
];

interface Data { manifest: IconManifest; attribution: Attribution; fileToEmoji: Record<string, string>; }

const stemOf = (file: string): string => file.replace(/\.svg$/, "");
const iconUrl = (set: IconSet, file: string): string => `${set.root ?? "img/icons/"}${set.dir}/${file}`;
// "U+xxxx" per codepoint (incl. ZWJ / variation selectors), space-joined.
function codepointLabel(emoji: string): string {
  return Array.from(emoji).map((c) => "U+" + (c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")).join(" ");
}
function nounCredit(attribution: Attribution, file: string): string {
  const a = attribution[file];
  if (!a) return "(attribution missing)";
  return `"${a.name}" icon by ${a.creator} from Noun Project CC BY 3.0`;
}

const BODY_STYLE: StyleObject = { width: "100%", height: "100%", boxSizing: "border-box", display: "flex", flexDirection: "column", background: "var(--bg-window)", color: "rgb(var(--c-fg))" };
const TOOLBAR_STYLE: StyleObject = { padding: "8px", flex: "0 0 auto", background: "rgb(var(--c-accent) / 0.04)", borderBottom: "1px solid rgb(var(--c-accent) / 0.35)" };
const SEARCH_STYLE: StyleObject = { width: "100%", height: "24px", border: "1px solid rgb(var(--c-accent) / 0.4)", fontSize: "16px" };
const MAIN_STYLE: StyleObject = { flex: "1 1 auto", minHeight: "0", display: "flex", flexDirection: "row" };
const SIDEBAR_STYLE: StyleObject = { flex: "0 0 160px", minWidth: "160px", overflowY: "auto" };
const COUNT_STYLE: StyleObject = { marginLeft: "auto", opacity: 0.5, fontSize: "13px", fontVariantNumeric: "tabular-nums" };
const ITEM_STYLE: StyleObject = { display: "flex", alignItems: "center", width: "100%" };
const GRID_STYLE: StyleObject = { flex: "1 1 auto", minWidth: "0", overflowY: "auto", padding: "8px", display: "grid", gridTemplateColumns: "repeat(auto-fill, 32px)", gap: "4px", alignContent: "start" };
const TILE_STYLE: StyleObject = { width: "32px", aspectRatio: "1", boxSizing: "border-box", padding: "4px", display: "flex", alignItems: "center", justifyContent: "center", borderRadius: "3px", border: "1px solid transparent", background: "rgb(var(--c-accent) / 0.03)", cursor: "var(--cursor-pointer)", "&:hover": { background: "rgb(var(--c-accent) / 0.12)", borderColor: "rgb(var(--c-accent) / 0.5)" } };
// Selected: the v1 accent-ring + stronger fill (style.css:80-83).
const TILE_SELECTED_STYLE: StyleObject = { ...TILE_STYLE, background: "rgb(var(--c-accent) / 0.28)", borderColor: "rgb(var(--c-accent))" };
const GLYPH_STYLE: StyleObject = { width: "24px", height: "24px" };
const IMG_STYLE: StyleObject = { width: "24px", height: "24px", objectFit: "contain" };
const EMPTY_STYLE: StyleObject = { gridColumn: "1 / -1", padding: "32px", textAlign: "center" };

export function App() {
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const [data, setData] = createSignal(null as Data | null);
  const [active, setActive] = createSignal(ALL);
  const [search, setSearch] = createSignal("");
  // oxlint-disable-next-line typescript/consistent-type-assertions
  const [selection, setSelection] = createSignal(null as { setId: string; file: string } | null);

  void (async () => {
    const [m, a, e] = await Promise.all([loadManifest(), loadAttribution(), loadEmoji()]);
    const fileToEmoji: Record<string, string> = {};
    for (const [emoji, file] of Object.entries(e)) fileToEmoji[file] = emoji;
    setData({ manifest: m, attribution: a, fileToEmoji });
  })();

  // Search is debounced — re-filtering hundreds of tiles per keystroke is what
  // makes typing feel like quicksand (v1 used 120ms).
  let searchCancel: (() => void) | null = null;
  const onSearch = (v: string): void => {
    searchCancel?.();
    searchCancel = timeout(120, () => { searchCancel = null; setSearch(v.trim().toLowerCase()); });
  };

  const countFor = (m: IconManifest, id: string): number =>
    id === ALL ? SETS.reduce((n, s) => n + (m[s.id]?.length ?? 0), 0) : m[id]?.length ?? 0;

  function pairsFor(m: IconManifest, id: string): { set: IconSet; file: string }[] {
    const out: { set: IconSet; file: string }[] = [];
    const sets = id === ALL ? SETS : (SET_BY_ID[id] ? [SET_BY_ID[id]] : []);
    for (const s of sets) for (const f of m[s.id] ?? []) out.push({ set: s, file: f });
    return out;
  }

  function tile(set: IconSet, file: string, sel: { setId: string; file: string } | null): ElementSpec {
    const selected = !!sel && sel.setId === set.id && sel.file === file;
    const style = selected ? TILE_SELECTED_STYLE : TILE_STYLE;
    const glyph = set.mono
      ? <Icon name={`${set.dir}:${stemOf(file)}`} style={GLYPH_STYLE} />
      : <Image src={iconUrl(set, file)} alt={stemOf(file)} style={IMG_STYLE} />;
    return (
      <Box style={style} data-glyph-tile="" data-set={set.id} data-file={file}
        onClick={() => { const s = selection(); setSelection(s && s.setId === set.id && s.file === file ? null : { setId: set.id, file }); }}>
        {glyph}
      </Box>
    );
  }

  // ── reactive grid: data / active / search / selection ─────────────────────
  function renderGrid(): ElementSpec | ElementSpec[] {
    const d = data();
    if (!d) return <Text style={EMPTY_STYLE}>Loading icons…</Text>;
    const q = search();
    const pairs = pairsFor(d.manifest, active());
    const filtered = q ? pairs.filter((p) => p.file.toLowerCase().includes(q)) : pairs;
    if (!filtered.length) {
      const label = active() === ALL ? "all sets" : (SET_BY_ID[active()]?.label ?? active());
      return <Empty style={EMPTY_STYLE}>{q ? `No matches for "${q}" in ${label}.` : `Nothing in ${label}.`}</Empty>;
    }
    const sel = selection();
    return filtered.map((p) => tile(p.set, p.file, sel));
  }

  function statusText(): string {
    const d = data();
    if (!d) return "Loading…";
    const sel = selection();
    if (sel) {
      const set = SET_BY_ID[sel.setId];
      const stem = stemOf(sel.file);
      const parts: string[] = [set?.label ?? sel.setId, stem];
      if (sel.setId === "dotto") {
        const emoji = d.fileToEmoji[sel.file] ?? "";
        if (emoji) { parts.push(emoji); parts.push(codepointLabel(emoji)); }
      }
      if (sel.setId === "noun-project") parts.push(nounCredit(d.attribution, sel.file));
      return parts.join("  ·  ");
    }
    const total = countFor(d.manifest, active());
    const q = search();
    if (q) {
      const shown = pairsFor(d.manifest, active()).filter((p) => p.file.toLowerCase().includes(q)).length;
      return `${shown} of ${total} icons match "${q}"`;
    }
    return `${total} icons`;
  }

  return (
    <Window title="Glyphs" width={640} height={540} minWidth={360} minHeight={320} bodyPadding={0}>
      <Box style={BODY_STYLE}>
        <Box style={TOOLBAR_STYLE}>
          <Input type="text" placeholder="Filter by name…" data-glyphs-search="" style={SEARCH_STYLE}
            controllerRef={(h: BoxHandle) => { timeout(0, () => h.focus()); }}
            onInput={(v: string) => onSearch(v)} />
        </Box>
        <Box style={MAIN_STYLE}>
          <Box style={SIDEBAR_STYLE}>
            {() => {
              const d = data();
              const m = d?.manifest ?? {};
              const cur = active();
              return (
                <Sidebar>
                  {SIDEBAR_GROUPS.map((group) => {
                    const items = group.items.filter((it) => it.id === ALL || (m[it.id]?.length ?? 0) > 0);
                    if (!items.length) return null;
                    return (
                      <SidebarSection header={group.header ?? undefined}>
                        {items.map((it) => (
                          <SidebarItem value={it.id} active={it.id === cur} onSelect={(v: string) => { setSelection(null); setActive(v); }}>
                            <Box style={ITEM_STYLE}>
                              <Text>{it.label}</Text>
                              <Text style={COUNT_STYLE}>{String(countFor(m, it.id))}</Text>
                            </Box>
                          </SidebarItem>
                        ))}
                      </SidebarSection>
                    );
                  })}
                </Sidebar>
              );
            }}
          </Box>
          <Box style={GRID_STYLE} data-glyphs-grid="">
            {() => renderGrid()}
          </Box>
        </Box>
        <Statusbar selectable>
          <Text data-glyphs-status="">{() => statusText()}</Text>
        </Statusbar>
      </Box>
    </Window>
  );
}
