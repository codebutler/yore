import { itemAt } from "../../sdk/std/array.ts";
import { signal, computed } from "../../sdk/std/signal.ts";
import { createHistory } from "../../sdk/lib/history.ts";
import {
  type Song,
  type Note,
  type Lane,
  lanes,
  nextId,
  songEnd,
  tempoMap,
  encodeSong,
  parseSong,
} from "./midi-file.ts";

export function createEditor(initial: Song, onChange: () => void) {
  const requiredAt = <T>(values: readonly T[], index: number, label: string): T => {
    const value = values[index];
    if (value === undefined)
      throw new RangeError(`${label} index ${String(index)} is out of range`);
    return value;
  };
  const trackAt = (tracks: Song["tracks"], index: number) =>
    requiredAt(tracks, index, "MIDI track");
  const setEventData = (event: { data: number[] }, index: number, value: number) => {
    if (index < 0 || index >= event.data.length)
      throw new RangeError(`MIDI event data index ${String(index)} is out of range`);
    event.data[index] = value;
  };
  const song = signal(initial);
  const parts = computed(() => lanes(song.get()));
  const laneKey = signal("");
  const selection = signal<readonly number[]>([]);
  const page = signal(0); // first visible quarter-note beat, zero based
  const span = signal(16);
  const topPitch = signal(84);
  const snap = signal(0.25);
  const cursor = signal(0); // tick position
  const clipboard: { notes: Note[] } = { notes: [] };
  const active = computed(
    () =>
      parts.get().find((p) => key(p) === laneKey.get()) ??
      parts.get().find((p) => p.notes.length) ??
      itemAt(parts.get(), 0),
  );
  const selectedIds = computed(() => new Set(selection.get()));
  const selected = computed(
    () => active.get()?.notes.filter((n) => selectedIds.get().has(n.id)) ?? [],
  );
  const tempos = computed(() => tempoMap(song.get()));
  const end = computed(() => songEnd(song.get()));
  let disposed = false;
  const history = createHistory({
    snapshot: () => encodeSong(song.get()),
    restore: (data: Uint8Array) => {
      song.set(parseSong(data));
      selection.set([]);
      onChange();
    },
    max: 60,
    equals: (a, b) => a.length === b.length && a.every((v, i) => v === b[i]),
  });
  history.sync();
  function mutate(label: string, change: (next: Song) => void) {
    if (disposed) return;
    const current = song.get();
    const next = {
      ...current,
      tracks: current.tracks.map((track) =>
        track.map((event) => ({ ...event, data: [...event.data] })),
      ),
    };
    change(next);
    song.set(next);
    history.commit(label);
    onChange();
  }
  function key(part: Lane) {
    return `${String(part.track)}:${String(part.channel)}`;
  }
  function pickLane(value: string) {
    laneKey.set(value);
    selection.set([]);
    const part = active.get();
    if (part?.notes.length) {
      const note = requiredAt(part.notes, 0, "Lane note");
      topPitch.set(Math.min(127, Math.max(35, note.pitch + 18)));
      page.set(Math.floor(note.tick / song.get().ppq / span.get()) * span.get());
    }
  }
  function quantize(tick: number) {
    const unit = song.get().ppq * snap.get();
    return Math.max(0, Math.round(unit ? Math.round(tick / unit) * unit : tick));
  }
  function add(tick: number, pitch: number, duration = song.get().ppq * (snap.get() || 0.25)) {
    const part = active.get();
    if (!part) return;
    const id = nextId(song.get());
    const at = quantize(tick);
    mutate("Add note", (next) =>
      trackAt(next.tracks, part.track).push(
        {
          id,
          tick: at,
          status: 0x90 | part.channel,
          data: [Math.max(0, Math.min(127, Math.round(pitch))), 100],
        },
        {
          id: id + 1,
          tick: at + Math.max(1, Math.round(duration)),
          status: 0x80 | part.channel,
          data: [Math.max(0, Math.min(127, Math.round(pitch))), 0],
        },
      ),
    );
    selection.set([id]);
  }
  function update(
    updates: readonly (Pick<Note, "id"> &
      Partial<Pick<Note, "tick" | "duration" | "pitch" | "velocity">>)[],
    label = "Edit notes",
  ) {
    const part = active.get();
    if (!part || !updates.length) return;
    const byId = new Map(part.notes.map((note) => [note.id, note]));
    mutate(label, (next) => {
      const events = new Map(trackAt(next.tracks, part.track).map((event) => [event.id, event]));
      for (const patch of updates) {
        const note = byId.get(patch.id);
        if (!note) continue;
        const on = events.get(note.id);
        const off = events.get(note.offId);
        if (!on || !off) throw new TypeError("MIDI note is missing its paired source events");
        on.tick = Math.max(0, Math.round(patch.tick ?? note.tick));
        off.tick = on.tick + Math.max(1, Math.round(patch.duration ?? note.duration));
        const pitch = Math.max(0, Math.min(127, Math.round(patch.pitch ?? note.pitch)));
        setEventData(on, 0, pitch);
        setEventData(off, 0, pitch);
        setEventData(
          on,
          1,
          Math.max(1, Math.min(127, Math.round(patch.velocity ?? note.velocity))),
        );
      }
    });
  }
  function remove() {
    const part = active.get();
    if (!part || !selected.get().length) return;
    const ids = new Set(selected.get().flatMap((n) => [n.id, n.offId]));
    mutate("Delete notes", (next) => {
      next.tracks[part.track] = trackAt(next.tracks, part.track).filter((e) => !ids.has(e.id));
    });
    selection.set([]);
  }
  function copy() {
    clipboard.notes = selected.get().map((n) => ({ ...n }));
  }
  function paste() {
    const part = active.get();
    if (!part || !clipboard.notes.length) return;
    const first = Math.min(...clipboard.notes.map((n) => n.tick));
    const ids: number[] = [];
    mutate("Paste notes", (next) => {
      let id = nextId(next);
      for (const note of clipboard.notes) {
        const tick = quantize(cursor.get()) + note.tick - first;
        ids.push(id);
        trackAt(next.tracks, part.track).push(
          { id: id++, tick, status: 0x90 | part.channel, data: [note.pitch, note.velocity] },
          {
            id: id++,
            tick: tick + note.duration,
            status: 0x80 | part.channel,
            data: [note.pitch, 0],
          },
        );
      }
    });
    selection.set(ids);
  }
  function instrument(program: number) {
    const part = active.get();
    if (!part) return;
    mutate("Change instrument", (next) => {
      // Programs are channel state, even when notes live in several SMF tracks.
      let found = false;
      for (const track of next.tracks)
        for (const e of track)
          if (e.status === (0xc0 | part.channel)) {
            setEventData(e, 0, program);
            found = true;
          }
      if (!found)
        trackAt(next.tracks, part.track).unshift({
          id: nextId(next),
          tick: 0,
          status: 0xc0 | part.channel,
          data: [program],
        });
    });
  }
  function tempo(bpm: number) {
    if (!Number.isFinite(bpm) || bpm < 4 || bpm > 1000) return;
    const micros = Math.round(60e6 / bpm);
    mutate("Set tempo", (next) => {
      const at = Math.round(cursor.get());
      const event = next.tracks
        .flat()
        .find((e) => e.tick === at && e.status === 0xff && e.meta === 0x51);
      const data = [(micros >> 16) & 255, (micros >> 8) & 255, micros & 255];
      if (event) event.data = data;
      else
        trackAt(next.tracks, 0).push({
          id: nextId(next),
          tick: at,
          status: 0xff,
          meta: 0x51,
          data,
        });
    });
  }
  function addTrack(drums = false) {
    const channels = new Set(parts.get().map((p) => p.channel));
    const channel = drums
      ? 9
      : Array.from({ length: 16 }, (_, i) => i).find((c) => c !== 9 && !channels.has(c));
    if (channel === undefined) throw new Error("All 15 melodic MIDI channels are in use.");
    const track = song.get().tracks.length;
    mutate("Add track", (next) => {
      next.format = 1;
      const id = nextId(next);
      next.tracks.push([
        {
          id,
          tick: 0,
          status: 0xff,
          meta: 3,
          data: Array.from(
            new TextEncoder().encode(drums ? "Drums" : `Track ${String(track + 1)}`),
          ),
        },
        { id: id + 1, tick: 0, status: 0xc0 | channel, data: [0] },
      ]);
    });
    laneKey.set(`${String(track)}:${String(channel)}`);
    selection.set([]);
  }
  function rename(name: string) {
    const part = active.get();
    if (!part || !name.trim()) return;
    mutate("Rename track", (next) => {
      const data = Array.from(new TextEncoder().encode(name.trim()));
      const event = trackAt(next.tracks, part.track).find((e) => e.status === 0xff && e.meta === 3);
      if (event) event.data = data;
      else
        trackAt(next.tracks, part.track).unshift({
          id: nextId(next),
          tick: 0,
          status: 0xff,
          meta: 3,
          data,
        });
    });
  }
  const first = active.get();
  if (first) pickLane(key(first));
  return {
    song,
    parts,
    active,
    laneKey,
    selection,
    selected,
    page,
    span,
    topPitch,
    snap,
    cursor,
    end,
    history,
    key,
    pickLane,
    quantize,
    add,
    update,
    remove,
    copy,
    paste,
    instrument,
    tempo,
    addTrack,
    rename,
    bpm: computed(
      () =>
        60e6 /
        (tempos
          .get()
          .slice()
          .reverse()
          .find((t) => t.tick <= cursor.get())?.micros ?? 500000),
    ),
    dispose() {
      disposed = true;
    },
  };
}
export type Editor = ReturnType<typeof createEditor>;
export function noteName(pitch: number): string {
  return `${String(["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"][pitch % 12])}${String(Math.floor(pitch / 12) - 1)}`;
}
