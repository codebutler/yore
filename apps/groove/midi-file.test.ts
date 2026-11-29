import { required as requiredFixtureValue } from "../../sdk/std/testing/required.ts";
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import {
  parseSong,
  encodeSong,
  lanes,
  blankSong,
  tickSeconds,
  secondsTick,
  songEnd,
  type Song,
} from "./midi-file.ts";
import { createEditor } from "./model.ts";

const music = new URL("../../music/", import.meta.url);
function events(song: Song) {
  return song.tracks.map((track) => track.map(({ id: _id, ...event }) => event));
}
for (const file of readdirSync(music).filter((name) => name.endsWith(".mid"))) {
  test(`lossless MIDI events and editable notes: ${file}`, () => {
    const song = parseSong(new Uint8Array(readFileSync(new URL(file, music))));
    const saved = parseSong(encodeSong(song));
    expect(events(saved)).toEqual(events(song));
    const parts = lanes(song);
    expect(parts.reduce((count, part) => count + part.notes.length, 0)).toBeGreaterThan(0);
    expect(
      lanes(saved).map((p) => p.notes.map(({ id: _id, offId: _offId, ...note }) => note)),
    ).toEqual(parts.map((p) => p.notes.map(({ id: _id, offId: _offId, ...note }) => note)));
    const editor = createEditor(song, () => {});
    const part = requiredFixtureValue(editor.active.get(), "bundled MIDI has an active lane");
    const note = part.notes[0];
    editor.update([
      {
        id: note.id,
        pitch: note.pitch === 127 ? 126 : note.pitch + 1,
        tick: songEnd(song) + song.ppq,
        duration: note.duration + song.ppq,
        velocity: 64,
      },
    ]);
    const reopened = requiredFixtureValue(
      lanes(parseSong(encodeSong(editor.song.get()))).find(
        (p) => p.track === part.track && p.channel === part.channel,
      ),
      "apps/groove/midi-file.test.ts requires lanes(parseSong(encodeSong(editor.song.get()))).find( (p) => p.track === part.track && p.channel ===",
    );
    const reopenedNotes: readonly unknown[] = reopened.notes;
    expect(reopenedNotes).toContainEqual(
      expect.objectContaining({
        pitch: note.pitch === 127 ? 126 : note.pitch + 1,
        tick: songEnd(song) + song.ppq,
        duration: note.duration + song.ppq,
        velocity: 64,
      }),
    );
    editor.history.undo();
    expect(events(parseSong(encodeSong(editor.song.get())))).toEqual(events(saved));
    editor.dispose();
  });
}

test("tempo conversion integrates each segment and round-trips tick positions", () => {
  const song = blankSong();
  song.tracks[0].push({ id: 5, tick: 960, status: 0xff, meta: 0x51, data: [15, 66, 64] }); // 60 BPM
  expect(tickSeconds(song, 1440)).toBe(2);
  expect(secondsTick(song, 2)).toBe(1440);
  expect(tickSeconds(song, 480)).toBe(0.5);
});
test("pasting at a paused playback position writes integer MIDI ticks", () => {
  const editor = createEditor(blankSong(), () => {});
  editor.add(0, 60, 240);
  editor.copy();
  editor.cursor.set(721.375);
  editor.snap.set(0);
  editor.paste();
  const notes = lanes(parseSong(encodeSong(editor.song.get())))[0].notes;
  expect(notes.map((note) => note.tick)).toEqual([0, 721]);
  expect(notes[1].duration).toBe(240);
  editor.dispose();
});
test("format 0 lanes separate channels, controllers and SysEx survive note edits", () => {
  const song: Song = {
    format: 0,
    ppq: 480,
    tracks: [
      [
        { id: 1, tick: 0, status: 0xf0, data: [0x7e, 0x7f, 9, 1, 0xf7] },
        { id: 2, tick: 0, status: 0xb0, data: [64, 127] },
        { id: 3, tick: 0, status: 0x90, data: [60, 80] },
        { id: 4, tick: 0, status: 0x99, data: [36, 100] },
        { id: 5, tick: 120, status: 0x89, data: [36, 0] },
        { id: 6, tick: 480, status: 0x80, data: [60, 64] },
        { id: 7, tick: 960, status: 0xb0, data: [64, 0] },
      ],
    ],
  };
  expect(lanes(song).map((p) => p.channel)).toEqual([0, 9]);
  const editor = createEditor(song, () => {});
  editor.selection.set([3]);
  editor.update([{ id: 3, pitch: 62 }]);
  expect(editor.song.get().tracks[0].find((e) => e.id === 6)?.data).toEqual([62, 64]);
  editor.remove();
  expect(editor.song.get().tracks[0].filter((e) => [1, 2, 7].includes(e.id))).toEqual(
    song.tracks[0].filter((e) => [1, 2, 7].includes(e.id)),
  );
});
test("overlapping equal pitches pair FIFO, zero-velocity note-on releases", () => {
  const song: Song = {
    format: 0,
    ppq: 96,
    tracks: [
      [
        { id: 1, tick: 0, status: 0x90, data: [60, 80] },
        { id: 2, tick: 10, status: 0x90, data: [60, 90] },
        { id: 3, tick: 20, status: 0x90, data: [60, 0] },
        { id: 4, tick: 30, status: 0x80, data: [60, 0] },
      ],
    ],
  };
  expect(lanes(song)[0].notes.map((n) => [n.id, n.offId, n.duration])).toEqual([
    [1, 3, 20],
    [2, 4, 20],
  ]);
});
test("running status and padded RIFF chunks", () => {
  const data = new Uint8Array([
    77, 84, 104, 100, 0, 0, 0, 6, 0, 0, 0, 1, 0, 96, 77, 84, 114, 107, 0, 0, 0, 11, 0, 0x90, 60,
    100, 96, 60, 0, 0, 255, 47, 0,
  ]);
  expect(lanes(parseSong(data))[0].notes[0].duration).toBe(96);
  const riff = new Uint8Array(12 + 10 + 8 + data.length + (data.length % 2));
  riff.set(new TextEncoder().encode("RIFF"));
  riff.set(new TextEncoder().encode("RMID"), 8);
  const view = new DataView(riff.buffer);
  view.setUint32(4, riff.length - 8, true);
  riff.set(new TextEncoder().encode("JUNK"), 12);
  view.setUint32(16, 1, true);
  riff[20] = 1;
  riff.set(new TextEncoder().encode("data"), 22);
  view.setUint32(26, data.length, true);
  riff.set(data, 30);
  expect(events(parseSong(riff))).toEqual(events(parseSong(data)));
  expect(() => parseSong(data.slice(0, -1))).toThrow();
});
test("add, resize, transpose, delete, undo, redo and paste persist as real notes", () => {
  let changes = 0;
  const editor = createEditor(blankSong(), () => changes++);
  editor.add(0, 60, 480);
  const first = editor.selected.get()[0];
  editor.update([{ id: first.id, tick: 480, pitch: 65, duration: 960, velocity: 72 }]);
  editor.copy();
  editor.cursor.set(1920);
  editor.paste();
  expect(editor.selected.get()[0]).toMatchObject({
    tick: 1920,
    pitch: 65,
    duration: 960,
    velocity: 72,
  });
  editor.remove();
  expect(editor.active.get()?.notes.length).toBe(1);
  editor.history.undo();
  expect(editor.active.get()?.notes.length).toBe(2);
  editor.history.redo();
  expect(editor.active.get()?.notes.length).toBe(1);
  expect(changes).toBe(6);
  editor.tempo(90);
  expect(editor.bpm.get()).toBeCloseTo(90, 3);
  editor.instrument(40);
  expect(editor.active.get()?.program).toBe(40);
  editor.addTrack(true);
  expect(editor.active.get()?.channel).toBe(9);
});

test("an empty MIDI song has no active lane and note edits remain inert", () => {
  let changes = 0;
  const editor = createEditor({ format: 1, ppq: 480, tracks: [] }, () => {
    changes++;
  });
  expect(editor.active.get()).toBeUndefined();
  expect(editor.selected.get()).toEqual([]);
  editor.add(0, 60);
  editor.update([{ id: 1, pitch: 62 }]);
  editor.remove();
  editor.copy();
  editor.paste();
  editor.rename("No track");
  expect(editor.song.get().tracks).toEqual([]);
  expect(changes).toBe(0);
  editor.dispose();
});
