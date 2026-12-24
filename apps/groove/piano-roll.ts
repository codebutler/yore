import type {
  VectorCanvasNode,
  VectorCanvasState,
  VectorCanvasPointerSample,
} from "../../sdk/gui/toolkit.ts";
import { Color } from "../../sdk/std/color.ts";
import { signal } from "../../sdk/std/signal.ts";
import type { Note, Song } from "./midi-file.ts";
import { noteName, type Editor } from "./model.ts";
import type { Transport } from "./transport.ts";

export const ROLL = { width: 960, height: 456, left: 56, top: 24, rows: 36, row: 12 };
export function createRoll(editor: Editor, transport: Transport) {
  const tool = signal<"select" | "draw">("select");
  const preview = signal<readonly Note[] | null>(null);
  let drag: {
    x: number;
    y: number;
    notes: Note[];
    resize: boolean;
    moved: boolean;
    /** The song they are notes of: the window may come to show another. */
    of: Song;
  } | null = null;
  function xAt(tick: number) {
    return (
      ROLL.left +
      ((tick / editor.song.get().ppq - editor.page.get()) / editor.span.get()) *
        (ROLL.width - ROLL.left)
    );
  }
  function tickAt(x: number) {
    return (
      (editor.page.get() + ((x - ROLL.left) / (ROLL.width - ROLL.left)) * editor.span.get()) *
      editor.song.get().ppq
    );
  }
  function yAt(pitch: number) {
    return ROLL.top + (editor.topPitch.get() - pitch) * ROLL.row;
  }
  function pointer(event: VectorCanvasPointerSample) {
    const { x, y, phase } = event;
    if (phase === "cancel") {
      drag = null;
      preview.set(null);
      return;
    }
    if (phase === "down") {
      if (event.button !== 0) return;
      if (y < ROLL.top && x >= ROLL.left) {
        transport.seek(editor.quantize(tickAt(x)));
        return;
      }
      if (x < ROLL.left || y < ROLL.top || y >= ROLL.height) return;
      const pitch = editor.topPitch.get() - Math.floor((y - ROLL.top) / ROLL.row);
      const hit = editor.active
        .get()
        ?.notes.slice()
        .reverse()
        .find(
          (note) =>
            note.pitch === pitch &&
            x >= xAt(note.tick) &&
            x <= Math.max(xAt(note.tick) + 4, xAt(note.tick + note.duration)),
        );
      if (!hit) {
        editor.selection.set([]);
        if (tool.get() === "draw") editor.add(tickAt(x), pitch);
        else editor.cursor.set(editor.quantize(tickAt(x)));
        return;
      }
      if (event.modifiers.shift || event.modifiers.ctrl || event.modifiers.meta) {
        const selected = editor.selection.get();
        editor.selection.set(
          selected.includes(hit.id)
            ? selected.filter((id) => id !== hit.id)
            : [...selected, hit.id],
        );
      } else if (!editor.selection.get().includes(hit.id)) editor.selection.set([hit.id]);
      transport.stop();
      drag = {
        x,
        y,
        notes: editor.selected.get().map((n) => ({ ...n })),
        resize: Math.abs(x - xAt(hit.tick + hit.duration)) < 7,
        moved: false,
        of: editor.song.get(),
      };
    } else if (phase === "move" && drag) {
      if (Math.abs(x - drag.x) + Math.abs(y - drag.y) < 3 && !drag.moved) return;
      drag.moved = true;
      const rawDelta = tickAt(x) - tickAt(drag.x);
      const unit = editor.song.get().ppq * editor.snap.get();
      let delta = Math.round(unit ? Math.round(rawDelta / unit) * unit : rawDelta);
      let pitches = Math.round((drag.y - y) / ROLL.row);
      if (!drag.resize && drag.notes.length) {
        delta = Math.max(delta, -Math.min(...drag.notes.map((n) => n.tick)));
        pitches = Math.max(
          -Math.min(...drag.notes.map((n) => n.pitch)),
          Math.min(127 - Math.max(...drag.notes.map((n) => n.pitch)), pitches),
        );
      }
      const movedDrag = drag;
      preview.set(
        movedDrag.notes.map((n) =>
          movedDrag.resize
            ? { ...n, duration: Math.max(1, n.duration + delta) }
            : { ...n, tick: n.tick + delta, pitch: n.pitch + pitches },
        ),
      );
    } else if (phase === "up" && drag) {
      const changes = preview.get();
      if (drag.moved && changes && drag.of === editor.song.get())
        editor.update(changes, drag.resize ? "Resize notes" : "Move notes");
      drag = null;
      preview.set(null);
    }
  }
  function scene(): VectorCanvasState {
    const content: VectorCanvasNode[] = [];
    const overlay: VectorCanvasNode[] = [];
    const fill = (color: Color) => ({ type: "solid" as const, color });
    content.push({
      kind: "rectangle",
      x: 0,
      y: 0,
      width: ROLL.width,
      height: ROLL.height,
      paint: fill(Color.window),
    });
    for (let row = 0; row < ROLL.rows; row++) {
      const pitch = editor.topPitch.get() - row;
      const y = ROLL.top + row * ROLL.row;
      const black = [1, 3, 6, 8, 10].includes(pitch % 12);
      content.push({
        kind: "rectangle",
        x: 0,
        y,
        width: ROLL.width,
        height: ROLL.row,
        paint: fill(Color.foreground.withOpacity(black ? 0.075 : 0.01)),
      });
      content.push({
        kind: "line",
        x1: 0,
        y1: y + ROLL.row,
        x2: ROLL.width,
        y2: y + ROLL.row,
        stroke: { color: Color.foreground.withOpacity(pitch % 12 === 0 ? 0.22 : 0.08), width: 1 },
      });
      content.push({
        kind: "text",
        x: 4,
        y: y + 1,
        value: noteName(pitch),
        fontFamily: "VT323",
        fontSize: 12,
        paint: fill(Color.foreground.withOpacity(pitch % 12 === 0 ? 1 : 0.55)),
      });
    }
    const span = editor.span.get();
    const divisions = span <= 16 ? 4 : 1;
    for (let i = 0; i <= span * divisions; i++) {
      const beat = editor.page.get() + i / divisions;
      const x = ROLL.left + (i / divisions / span) * (ROLL.width - ROLL.left);
      content.push({
        kind: "line",
        x1: x,
        y1: ROLL.top,
        x2: x,
        y2: ROLL.height,
        stroke: { color: Color.accent.withOpacity(i % divisions === 0 ? 0.24 : 0.08), width: 1 },
      });
      if (i % divisions === 0 && (span <= 16 || i % 4 === 0))
        content.push({
          kind: "text",
          x: x + 3,
          y: 3,
          value: String(beat + 1),
          fontFamily: "VT323",
          fontSize: 15,
          paint: fill(Color.accent),
        });
    }
    const previews = new Map(preview.get()?.map((n) => [n.id, n]) ?? []);
    const selectedIds = new Set(editor.selection.get());
    for (const original of editor.active.get()?.notes ?? []) {
      const note = previews.get(original.id) ?? original;
      const start = xAt(note.tick),
        finish = xAt(note.tick + note.duration),
        y = yAt(note.pitch);
      if (finish < ROLL.left || start > ROLL.width || y < ROLL.top || y >= ROLL.height) continue;
      const selected = selectedIds.has(note.id);
      content.push({
        kind: "rectangle",
        key: `note-${String(note.id)}`,
        x: Math.max(ROLL.left, start),
        y: y + 1,
        width: Math.max(3, Math.min(ROLL.width, finish) - Math.max(ROLL.left, start)),
        height: ROLL.row - 2,
        paint: fill(Color.accent.withOpacity(selected ? 1 : 0.35 + (note.velocity / 127) * 0.5)),
        stroke: { color: selected ? Color.foreground : Color.accent, width: selected ? 1.5 : 0.5 },
      });
    }
    const cursor = xAt(editor.cursor.get());
    if (cursor >= ROLL.left && cursor <= ROLL.width)
      overlay.push({
        kind: "line",
        x1: cursor,
        y1: 0,
        x2: cursor,
        y2: ROLL.height,
        stroke: { color: Color.danger, width: 2 },
      });
    return {
      width: ROLL.width,
      height: ROLL.height,
      content,
      overlay,
      appearance: "plain",
      cursor: tool.get() === "draw" ? "crosshair" : "default",
    };
  }
  return { tool, scene, pointer };
}
