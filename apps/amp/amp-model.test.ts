import { bindTestStorage } from "../../sdk/platform/storage-test-fixture.ts";
import { createAmpStore } from "./store.ts";
import { expect, test } from "bun:test";
import {
  BACKEND_OPTIONS,
  currentBackendKey,
  formatTime,
  isAudioEntry,
  isListName,
  isStreamList,
  libraryFromEntries,
  nowPlayingTitle,
  pickAdjacentIndex,
  secondsToMs,
} from "./amp-model.ts";

test("formatTime clamps and pads", () => {
  expect(formatTime(0)).toBe("0:00");
  expect(formatTime(9)).toBe("0:09");
  expect(formatTime(65)).toBe("1:05");
  expect(formatTime(-5)).toBe("0:00");
  expect(formatTime(3599)).toBe("59:59");
});

test("secondsToMs rounds", () => {
  expect(secondsToMs(1.2344)).toBe(1234);
  expect(secondsToMs(0)).toBe(0);
});

test("libraryFromEntries keeps music, formats Artist · Title", () => {
  const lib = libraryFromEntries([
    { type: "music", file: "a.mid", title: "My Immortal", artist: "Evanescence" },
    { type: "music", file: "b.mid", title: "Solo" },
    { type: "image", file: "c.png", title: "nope" },
    { type: "music", title: "no-file" },
  ]);
  expect(lib).toEqual([
    { file: "a.mid", title: "Evanescence · My Immortal" },
    { file: "b.mid", title: "Solo" },
  ]);
});

test("nowPlayingTitle prefers artist · title then falls back", () => {
  expect(nowPlayingTitle({ artist: "Aqua", title: "Barbie Girl" })).toBe("Aqua · Barbie Girl");
  expect(nowPlayingTitle({ title: "Just Title" })).toBe("Just Title");
  expect(nowPlayingTitle({ name: "clip.mp3" })).toBe("clip.mp3");
  expect(nowPlayingTitle({})).toBe("Audio");
});

test("pickAdjacentIndex steps and wraps", () => {
  const base = { total: 3, shuffle: false };
  expect(pickAdjacentIndex({ ...base, current: 0, direction: 1, wrap: false })).toBe(1);
  expect(pickAdjacentIndex({ ...base, current: 2, direction: 1, wrap: false })).toBe(-1);
  expect(pickAdjacentIndex({ ...base, current: 2, direction: 1, wrap: true })).toBe(0);
  expect(pickAdjacentIndex({ ...base, current: 0, direction: -1, wrap: true })).toBe(2);
  expect(pickAdjacentIndex({ ...base, current: -1, direction: 1, wrap: false })).toBe(0);
  expect(
    pickAdjacentIndex({ total: 0, current: -1, shuffle: false, direction: 1, wrap: true }),
  ).toBe(-1);
});

test("pickAdjacentIndex shuffle avoids current", () => {
  // rng forces index 1 first (== current), then 2.
  const seq = [1 / 3, 2 / 3];
  let i = 0;
  const rng = () => seq[i++];
  expect(
    pickAdjacentIndex({ total: 3, current: 1, shuffle: true, direction: 1, wrap: true, rng }),
  ).toBe(2);
});

test("currentBackendKey maps backend + soundfont", () => {
  expect(currentBackendKey("fluidsynth", "soundfonts/GeneralUser-GS.sf3")).toBe(
    "fluidsynth:GeneralUser-GS",
  );
  expect(currentBackendKey("fluidsynth", "soundfonts/Meowsic-Cat.sf3")).toBe(
    "fluidsynth:Meowsic-Cat",
  );
  expect(currentBackendKey("hybrid", "")).toBe("hybrid");
  expect(currentBackendKey("soundfont", "")).toBe("soundfont");
  expect(BACKEND_OPTIONS.map((o) => o.key)).toContain("hybrid");
});

test("library retains audio-file VFS identity alongside seeded MIDI", () => {
  expect(
    libraryFromEntries([
      { type: "music", file: "music/seed.mid", title: "Seed" },
      { type: "file", kind: "audio", path: "/Home/Music/recording.wav", name: "recording.wav" },
      { type: "file", path: "/Home/Music/notes.txt", name: "notes.txt" },
      { type: "music", kind: "audio", path: null, title: "Missing identity" },
    ]),
  ).toEqual([
    { file: "music/seed.mid", title: "Seed" },
    { kind: "audio", file: "/Home/Music/recording.wav", title: "recording.wav" },
  ]);
});

test("a real file's audio media type puts it in the library (a standalone app's ~/Music)", () => {
  // Real files (sdk/system/files/internal/real-file-system.ts) carry a mime
  // and no imported `kind`; MIDI keeps its synthesizer.
  expect(
    libraryFromEntries([
      { type: "file", path: "/Home/Music/logon.wav", name: "logon.wav", mime: "audio/wav" },
      { type: "file", path: "/Home/Music/song.mp3", name: "song.mp3", mime: "audio/mpeg" },
      { type: "file", path: "/Home/Music/tune.mid", name: "tune.mid", mime: "audio/midi" },
      { type: "file", path: "/Home/Music/cover.png", name: "cover.png", mime: "image/png" },
    ]),
  ).toEqual([
    { kind: "audio", file: "/Home/Music/logon.wav", title: "logon.wav" },
    { kind: "audio", file: "/Home/Music/song.mp3", title: "song.mp3" },
    { kind: "midi", file: "/Home/Music/tune.mid", title: "tune.mid" },
  ]);
  expect(isAudioEntry({ mime: "audio/midi", name: "tune.mid" })).toBe(true);
  expect(isAudioEntry({ mime: "text/plain" })).toBe(false);
});

test("a list of addresses is known by its first bytes, and played only as a list", () => {
  for (const head of [
    "#EXTM3U\nhttps://a.example/x",
    "\uFEFF#EXTINF:1,",
    "[playlist]\n",
    "\n<MPD ",
  ])
    expect([head, isStreamList(head)]).toEqual([head, true]);
  for (const head of ["ID3\x04", "RIFF\x00\x00\x00\x00WAVE", "OggS", "fLaC", ""])
    expect([head, isStreamList(head)]).toEqual([head, false]);
  expect(["radio.m3u", "radio.M3U8", "radio.pls", "song.mp3", "m3u"].filter(isListName)).toEqual([
    "radio.m3u",
    "radio.M3U8",
    "radio.pls",
  ]);
});

test("saved and exported MIDI files use the VFS MIDI player, not the audio element", () => {
  expect(
    libraryFromEntries([
      {
        type: "music",
        path: "/Home/Music/Song.mid",
        mime: "audio/midi",
        title: "Song",
        artist: "Artist",
      },
      { type: "file", kind: "audio", path: "/Home/Music/export.mid", name: "export.mid" },
    ]),
  ).toEqual([
    { kind: "midi", file: "/Home/Music/Song.mid", title: "Artist · Song" },
    { kind: "midi", file: "/Home/Music/export.mid", title: "export.mid" },
  ]);
});

test("stored repeat mode admits known modes and defaults malformed values to Off", () => {
  for (const [stored, expected] of [
    ["one", "one"],
    ["all", "all"],
    ["off", "off"],
    ["", "off"],
    ["corrupt", "off"],
  ]) {
    const release = bindTestStorage(new Map([["yore-repeat", stored]]));
    try {
      expect(createAmpStore().repeatMode.get()).toBe(expected);
    } finally {
      release();
    }
  }
});
