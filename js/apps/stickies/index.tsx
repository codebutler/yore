// Stickies — desktop sticky notes (v1 parity: legacy/apps/stickies/index.js).
// Notes are VFS records under /Home/Library/Stickies; each is a sticky-band
// window (sticky + noTaskButton) keyed by its inode. The open windows are a
// reactive keyed list over the directory listing: the dir-watch (vfs.subscribe)
// is the single source of truth — creating/deleting a record adds/removes its
// window. Geometry + body persist into the record (round-trip via the Window
// x/y/w/h props + onGeometryChange).
//
// CORE SLICE (this build): multi-note create/list/body/geometry/delete + the
// dir-watch reconcile + a tray icon with the live count. DEFERRED to a per-note
// reactive-store follow-up (a keyed list over a snapshot can't push live per-note
// property changes into an already-rendered window): live colour change, pin-to-
// desktop toggle, inline rename — plus the spec's chrome/migration deferrals.
// See docs/superpowers/stickies-parity-spec.md.
import { Window, Box, TextArea } from "pc-ui";
import { createSignal, onCleanup } from "solid";
import { list, readById, patchById, write, mkdir, moveToTrash, remove, subscribe } from "pc-os/vfs";
import { timeout } from "pc-os/time";
import { confirmDialog } from "pc-os/dialog";
import { addTrayIcon, updateTrayIcon, removeTrayIcon, hasTrayIcon } from "pc-os/tray";
import type { StyleObject } from "pc-ui";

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

interface NoteRec { body?: string; x?: number; y?: number; w?: number; h?: number }
interface ListItem { id: string; path: string; name: string; type: string }
interface Note { id: string; path: string; name: string; body: string; x: number; y: number; w: number; h: number }

const BODY: StyleObject = {
  width: "100%",
  height: "100%",
  minHeight: "0",
  boxSizing: "border-box",
  background: "var(--sticky-paper, #fdf6b2)",
};
const AREA: StyleObject = {
  width: "100%",
  height: "100%",
  boxSizing: "border-box",
  border: "0",
  resize: "none",
  padding: "8px",
  background: "transparent",
  color: "rgb(var(--c-fg))",
  fontFamily: "'VT323', monospace",
  fontSize: "16px",
  lineHeight: "1.25",
};

/** Fire-and-forget a VFS write, logging failures (no .then/.catch chains). */
function fire(p: Promise<unknown>, label: string): void {
  void (async () => { try { await p; } catch (e) { console.error(label, e); } })();
}

export function App() {
  const [notes, setNotes] = createSignal<Note[]>([]);
  // Live body per note (the textarea is browser-owned; this mirrors edits so the
  // "unloved" delete check + the no-op save skip see the current text).
  const liveBody = new Map<string, string>();
  const lastSaved = new Map<string, string>();
  const cancelBodyTimer = new Map<string, () => void>();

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
    return {
      id: it.id,
      path: it.path,
      name: it.name,
      body: typeof rec?.body === "string" ? rec.body : "",
      x: num(rec?.x, snap(BASE_X)),
      y: num(rec?.y, snap(BASE_Y)),
      w: num(rec?.w, DEFAULT_W),
      h: num(rec?.h, DEFAULT_H),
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

  // Initial: ensure the dir, auto-create one note on an empty store, then load.
  fire((async () => {
    await ensureDir();
    if ((await listFiles()).length === 0) await createNote();
    await reload();
  })(), "[stickies] init");

  return (
    <Box data-stickies="">
      {() =>
        notes().map((note) => (
          <Window
            key={note.id}
            title={"sticky:" + note.id}
            label={note.name}
            instanceKey={note.id}
            width={note.w}
            height={note.h}
            x={note.x}
            y={note.y}
            minWidth={140}
            minHeight={100}
            sticky
            noTaskButton
            noMaximize
            noMinimize
            onBeforeClose={() => requestDelete(note)}
            onGeometryChange={(g: { x: number; y: number; w: number; h: number }) => saveGeom(note.id, g)}
          >
            <Box style={BODY} data-sticky={note.id}>
              <TextArea value={note.body} onInput={(v: string) => saveBody(note.id, v)} style={AREA} />
            </Box>
          </Window>
        ))
      }
    </Box>
  );
}
