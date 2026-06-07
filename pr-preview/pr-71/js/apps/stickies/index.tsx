// Stickies — desktop sticky notes (v1 parity: legacy/apps/stickies/index.js).
// Notes are VFS records under /Home/Library/Stickies; each is a sticky-band
// window (sticky + noTaskButton) keyed by its inode. The open windows are a
// reactive keyed list over the directory listing: the dir-watch (vfs.subscribe)
// is the single source of truth — creating/deleting a record adds/removes its
// window. Body + geometry + colour persist into the record (geometry round-trips
// via the Window x/y/w/h props + onGeometryChange; colour via a per-note signal
// the body's reactive paper-bg reads).
//
// The body marker is data-note-body (NOT data-sticky — the Window `sticky` prop
// already stamps data-sticky on the FRAME, so an app data-sticky collides).
// DEFERRED to a follow-up: pin-to-desktop toggle + inline rename (dynamic window
// flags/label); plus the spec's chrome/migration deferrals.
import { Window, Box, TextArea } from "pc-ui";
import type { StyleObject, BoxHandle } from "pc-ui";
import { createSignal, createEffect, onCleanup } from "solid";
import { list, readById, patchById, write, mkdir, moveToTrash, remove, renameById, subscribe } from "pc-os/vfs";
import { timeout } from "pc-os/time";
import { confirmDialog, promptDialog } from "pc-os/dialog";
import { openMenu } from "pc-os/menu";
import type { MenuEntry } from "pc-os/menu";
import { isDark } from "pc-os/theme";
import { addTrayIcon, updateTrayIcon, removeTrayIcon, hasTrayIcon } from "pc-os/tray";

const DIR = "/Home/Library/Stickies";
const DEFAULT_W = 220;
const DEFAULT_H = 180;
const CELL = 10;
const BASE_X = 80;
const BASE_Y = 80;
const STEP = 30;
const SAVE_DEBOUNCE_MS = 400;
const TRAY_ID = "stickies";

const snap = (v: number): number => Math.round(v / CELL) * CELL;
const num = (v: unknown, d: number): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

interface NoteRec { body?: string; x?: number; y?: number; w?: number; h?: number; color?: string }
interface ListItem { id: string; path: string; name: string; type: string }
interface Note { id: string; path: string; name: string; body: string; x: number; y: number; w: number; h: number; color: string }

// Paper palette (v1 style.css --sticky-paper, light + dark): a deliberate note
// palette, not theme tokens — explicit per-mode values picked by isDark().
const COLORS = [
  { id: "yellow", label: "Yellow" },
  { id: "pink", label: "Pink" },
  { id: "green", label: "Green" },
  { id: "blue", label: "Blue" },
  { id: "purple", label: "Purple" },
  { id: "gray", label: "Gray" },
] as const;
const PAPER_LIGHT: Record<string, string> = { yellow: "#fff8c4", pink: "#ffd0e0", green: "#d6f3c2", blue: "#c8e6ff", purple: "#e4d6ff", gray: "#e6e6e6" };
const PAPER_DARK: Record<string, string> = { yellow: "#3a3416", pink: "#3e1c28", green: "#1f3a16", blue: "#15314c", purple: "#2a1c4a", gray: "#2a2a2a" };
const paperFor = (c: string): string => (isDark() ? PAPER_DARK : PAPER_LIGHT)[c] ?? PAPER_LIGHT["yellow"];
// Per-paper accent as an `R G B` triplet (v1 style.css cb-window[app="stickies"]
// --c-accent, light + dark) — fed to the Window `accent` prop so the frame border,
// shadow, and active titlebar tint into the note's colour family instead of the
// theme accent. Flips with the theme like the paper.
const ACCENT_LIGHT: Record<string, string> = { yellow: "200 168 0", pink: "215 96 144", green: "122 176 80", blue: "74 143 200", purple: "140 102 200", gray: "138 138 138" };
const ACCENT_DARK: Record<string, string> = { yellow: "138 122 64", pink: "160 80 120", green: "90 128 64", blue: "74 112 152", purple: "106 80 152", gray: "112 112 112" };
const accentFor = (c: string): string => (isDark() ? ACCENT_DARK : ACCENT_LIGHT)[c] ?? ACCENT_LIGHT["yellow"];

// Per-paper INK (the body text colour), light + dark — verbatim v1 style.css
// --sticky-ink. v1 colours the note text a dark/light tint of its paper (NOT the
// theme --c-fg, which reads bluish here); flips with the theme like the paper.
const INK_LIGHT: Record<string, string> = { yellow: "#4a3b00", pink: "#4a1a2a", green: "#1f3a0f", blue: "#0f2a4a", purple: "#2a1a4a", gray: "#2a2a2a" };
const INK_DARK: Record<string, string> = { yellow: "#f0e29a", pink: "#f5cad8", green: "#d6f3c2", blue: "#c8e6ff", purple: "#e4d6ff", gray: "#d9d9d9" };
const inkFor = (c: string): string => (isDark() ? INK_DARK : INK_LIGHT)[c] ?? INK_LIGHT["yellow"];

const BODY: StyleObject = { width: "100%", height: "100%", minHeight: "0", boxSizing: "border-box", background: PAPER_LIGHT["yellow"] };
// Ruled-paper line height (v1 --sticky-line-height) + the faint rule tint (v1
// --sticky-line-color: black/0.1 light, white/0.1 dark — NOT the accent/fg).
const LINE_H = "1.5em";
const ruleColor = (): string => (isDark() ? "rgb(255 255 255 / 0.1)" : "rgb(0 0 0 / 0.1)");
// The INK colour + line tint ride CSS custom properties (v1's --sticky-ink /
// --sticky-line-color), set reactively on the BODY box so they inherit into the
// TextArea (which takes no controllerRef). The ruled gradient + text colour just
// reference the vars — no per-element handle needed.
const AREA: StyleObject = {
  width: "100%", height: "100%", boxSizing: "border-box", border: "0", resize: "none",
  padding: `8px 12px`, background: "transparent", color: "var(--sticky-ink)",
  // The TextArea primitive bakes INPUT-field form chrome (VT323/14px + letter-spacing
  // 0.03em + a focus outline); a body-text note opts out (v1 base.css note). Reset what
  // the font/size below doesn't already override so the note matches v1's plain textarea:
  // no letter-spacing (v1 sets none — the 0.03em shifted glyph metrics) and no focus ring.
  letterSpacing: "normal", outline: "0", "&:focus": { outline: "0" },
  // Comic Neue (loaded via the index.html Google Fonts link, shared with v1); cursive fallback.
  fontFamily: "'Comic Neue', cursive", fontSize: "16px", lineHeight: LINE_H,
  backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent calc(${LINE_H} - 1px), var(--sticky-line-color) calc(${LINE_H} - 1px), var(--sticky-line-color) ${LINE_H})`,
  backgroundPosition: "0 8px",
  backgroundRepeat: "repeat",
  backgroundAttachment: "local",
};

/** Fire-and-forget a VFS write, logging failures (no .then/.catch chains). */
function fire(p: Promise<unknown>, label: string): void {
  void (async () => { try { await p; } catch (e) { console.error(label, e); } })();
}

export function App() {
  const [notes, setNotes] = createSignal<Note[]>([]);
  const liveBody = new Map<string, string>();
  const lastSaved = new Map<string, string>();
  const cancelBodyTimer = new Map<string, () => void>();
  // Per-note colour signal, cached by id so it's STABLE across keyed-child
  // re-runs (a same-key reload re-runs the child; a fresh signal each time would
  // desync the body's reactive paper-bg effect from the menu's setter). The
  // window's bg effect reads colorGet(id); the colour menu calls colorSet(id).
  const colorSig = new Map<string, [() => string, (c: string) => void]>();
  const ensureColorSig = (id: string, initial: string): [() => string, (c: string) => void] => {
    let s = colorSig.get(id);
    if (!s) { s = createSignal(initial); colorSig.set(id, s); }
    return s;
  };

  const ensureDir = async (): Promise<void> => {
    try {
      await mkdir(DIR, { icon: { base: "px-folder", inside: "px-sticker" } });
    } catch (e: unknown) {
      const code = e && typeof e === "object" && "code" in e ? e.code : null;
      if (code !== "EEXIST" && code !== "EISDIR") throw e;
    }
  };

  const listFiles = async (): Promise<ListItem[]> => {
    try {
      const items: ListItem[] = await list(DIR);
      return items.filter((it) => it.type !== "folder");
    } catch {
      return [];
    }
  };

  const toNote = async (it: ListItem): Promise<Note> => {
    let rec: NoteRec | null = null;
    try { rec = await readById(it.id); } catch { rec = null; }
    const color = typeof rec?.color === "string" && rec.color in PAPER_LIGHT ? rec.color : "yellow";
    return {
      id: it.id, path: it.path, name: it.name,
      body: typeof rec?.body === "string" ? rec.body : "",
      x: num(rec?.x, snap(BASE_X)), y: num(rec?.y, snap(BASE_Y)),
      w: num(rec?.w, DEFAULT_W), h: num(rec?.h, DEFAULT_H), color,
    };
  };

  const updateTray = (count: number): void => {
    updateTrayIcon(TRAY_ID, { tooltip: count > 0 ? `Stickies (${count})` : "Stickies" });
  };

  const reload = async (): Promise<void> => {
    const files = await listFiles();
    const next: Note[] = [];
    for (const it of files) {
      const note = await toNote(it);
      liveBody.set(note.id, note.body);
      lastSaved.set(note.id, note.body);
      colorSig.get(note.id)?.[1](note.color); // sync an external colour change into an open window
      next.push(note);
    }
    setNotes(next);
    updateTray(next.length);
  };

  const nextName = async (): Promise<string> => {
    const taken = new Set((await listFiles()).map((i) => i.name));
    let n = 1;
    while (taken.has("Sticky " + n)) n++;
    return "Sticky " + n;
  };

  const placement = (): { x: number; y: number } => {
    const taken = new Set(notes().map((nt) => nt.x + "," + nt.y));
    for (let i = 0; i < 12; i++) {
      const x = snap(BASE_X + i * STEP);
      const y = snap(BASE_Y + i * STEP);
      if (!taken.has(x + "," + y)) return { x, y };
    }
    return { x: snap(BASE_X), y: snap(BASE_Y) };
  };

  const createNote = async (): Promise<void> => {
    await ensureDir();
    const name = await nextName();
    const p = placement();
    await write(DIR + "/" + name, { type: "note", creator: "stickies", body: "", x: p.x, y: p.y, w: DEFAULT_W, h: DEFAULT_H });
    // The dir-watch reconcile opens its window.
  };

  const saveBody = (id: string, body: string): void => {
    liveBody.set(id, body);
    cancelBodyTimer.get(id)?.();
    cancelBodyTimer.set(id, timeout(SAVE_DEBOUNCE_MS, () => {
      if (body === lastSaved.get(id)) return;
      lastSaved.set(id, body);
      fire(patchById(id, { body }), "[stickies] body save");
    }));
  };

  const saveGeom = (id: string, g: { x: number; y: number; w: number; h: number }): void => {
    fire(patchById(id, { x: g.x, y: g.y, w: g.w, h: g.h }), "[stickies] geom save");
  };

  // The LIVE record for an id. The keyed-child closure's `note` snapshot goes stale
  // after a rename (the window is reused without re-running the child), so the menu /
  // rename / title all resolve the current note from the dir-watch listing by id.
  const cur = (id: string): Note | undefined => notes().find((n) => n.id === id);

  // Rename… (v1 renameSticky): a text dialog → renameById. The dir-watch reconcile
  // updates notes(), and the reactive title (the Window `label` accessor below reads
  // notes()) refreshes the titlebar in place — no re-mount.
  const renameSticky = async (id: string): Promise<void> => {
    const current = cur(id)?.name ?? "";
    const next = await promptDialog("New name:", { title: "Rename sticky", defaultValue: current, okLabel: "Rename", trim: true });
    if (next == null || next === "" || next === current) return;
    try { await renameById(id, { name: next }); } catch (e) { console.error("[stickies] rename failed:", e); }
  };

  // Right-click → the paper-colour palette + Rename… / Delete (v1 openStickyMenu;
  // Pin-to-Desktop stays the standing deferral). The colour onSelect pushes the
  // change into the open window's reactive bg immediately; patchById persists it.
  const openStickyMenu = (note: Note, current: string, x: number, y: number): void => {
    const items: MenuEntry[] = COLORS.map((c) => ({
      label: c.label,
      indicator: "radio",
      current: c.id === current,
      onSelect: () => {
        colorSig.get(note.id)?.[1](c.id);
        fire(patchById(note.id, { color: c.id }), "[stickies] colour save");
      },
    }));
    items.push({ separator: true });
    items.push({ label: "Rename…", onSelect: () => { fire(renameSticky(note.id), "[stickies] rename"); } });
    items.push({ label: "Delete", onSelect: () => { fire(requestDelete(cur(note.id) ?? note), "[stickies] delete-menu"); } });
    openMenu({ x, y, items });
  };

  // X-button → delete. An "unloved" note (empty body + still the default name)
  // hard-deletes silently; anything the user touched prompts → Trash. Window
  // removal is reactive (the dir-watch drops the record from notes()), so we
  // never let the close flow tear the window down (onBeforeClose returns false).
  const requestDelete = async (note: Note): Promise<boolean> => {
    const body = (liveBody.get(note.id) ?? note.body).trim();
    const unloved = !body && /^Sticky \d+$/.test(note.name);
    if (unloved) {
      try { await remove(note.path); } catch (e) { console.error("[stickies] delete:", e); }
      return false;
    }
    const ok = await confirmDialog(`Move "${note.name}" to the Trash?`, { title: "Delete Sticky", okLabel: "Move to Trash", cancelLabel: "Cancel" });
    if (ok) { try { await moveToTrash(note.path); } catch (e) { console.error("[stickies] trash:", e); } }
    return false;
  };

  // Tray icon — live count; clicking makes a new sticky (v1 opened a New/Quit
  // menu; that's deferred with the per-note follow-up).
  if (!hasTrayIcon(TRAY_ID)) {
    addTrayIcon({ id: TRAY_ID, icon: "px-sticker", tooltip: "Stickies", onClick: () => { fire(createNote(), "[stickies] new"); } });
  }
  onCleanup(() => removeTrayIcon(TRAY_ID));

  // Watch the dir (debounced) — the single reconcile path for add/remove.
  let cancelWatch: (() => void) | null = null;
  const off = subscribe(DIR, () => {
    cancelWatch?.();
    cancelWatch = timeout(60, () => { fire(reload(), "[stickies] reload"); });
  });
  onCleanup(() => { off(); cancelWatch?.(); });

  // Initial: ensure the dir, then a SINGLE reload path — on an empty store
  // createNote()'s write triggers the dir-watch reload; on a non-empty store
  // reload directly (no write, so the watch won't fire).
  fire((async () => {
    await ensureDir();
    if ((await listFiles()).length === 0) await createNote();
    else await reload();
  })(), "[stickies] init");

  return (
    <Box data-stickies="">
      {() =>
        notes().map((note) => {
          // Stable per-note colour signal (reused across keyed-child re-runs).
          const [color] = ensureColorSig(note.id, note.color);
          return (
            <Window
              key={note.id}
              title={"sticky:" + note.id}
              label={() => cur(note.id)?.name ?? note.name}
              instanceKey={note.id}
              width={note.w}
              height={note.h}
              x={note.x}
              y={note.y}
              minWidth={140}
              minHeight={100}
              sticky
              inactiveRollupTop={14}
              noTaskButton
              accent={() => accentFor(color())}
              onBeforeClose={() => requestDelete(note)}
              onGeometryChange={(g: { x: number; y: number; w: number; h: number }) => saveGeom(note.id, g)}
            >
              <Box
                style={BODY}
                data-note-body={note.id}
                controllerRef={(h: BoxHandle) => { createEffect(() => {
                  // Set the paper + the inherited v1 vars (--sticky-ink / --sticky-line-color)
                  // the TextArea's text colour + ruled gradient reference — reactive on colour()/theme.
                  h.setStyle("background", paperFor(color()));
                  h.setStyle("--sticky-ink", inkFor(color()));
                  h.setStyle("--sticky-line-color", ruleColor());
                }); }}
                onContextMenu={(e: MouseEvent) => { e.preventDefault(); openStickyMenu(note, color(), e.clientX, e.clientY); }}
              >
                <TextArea value={note.body} onInput={(v: string) => saveBody(note.id, v)} style={AREA} />
              </Box>
            </Window>
          );
        })
      }
    </Box>
  );
}
