// amp-model.ts — Amp's pure, browser-free helpers (bun-tested leaf). No DOM,
// no storage, no toolkit — just the formatting + list/backend math the
// orchestrator and driver lean on. Kept dependency-light so `bun test` can
// import it headless.

export const SEC_PER_MS = 1 / 1000;
export const secondsToMs = (s: number): number => Math.round(s * 1000);

/** m:ss clock readout, clamped at zero. */
export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return String(Math.floor(s / 60)) + ":" + String(s % 60).padStart(2, "0");
}

export interface Track {
  kind?: "audio" | "midi";
  file: string;
  title: string;
}

export interface MusicEntry {
  kind?: string | null;
  path?: string | null;
  name?: string;
  type?: string;
  file?: string;
  title?: string;
  artist?: string;
  mime?: string;
  origName?: string;
}

/** MIDI files use a synthesizer even when their bytes live in the user filesystem. */
export function isMidiEntry(entry: MusicEntry): boolean {
  return (
    entry.kind === "midi" ||
    /^(audio\/(x-)?midi|audio\/mid)$/i.test(entry.mime ?? "") ||
    /\.(mid|midi|rmi)$/i.test(entry.name ?? entry.origName ?? entry.path ?? entry.file ?? "")
  );
}

/** Sampled audio (WAV, MP3, …) a media player decodes: a file imported into
 *  the desktop carries `kind: "audio"`, while a real file (a standalone
 *  app's ~/Music) says what it is only by its media type. MIDI is not
 *  sampled audio, so isMidiEntry is asked first. */
export function isAudioEntry(entry: MusicEntry): boolean {
  return entry.kind === "audio" || /^audio\//i.test(entry.mime ?? "");
}

/** Whether what starts with `head` is a list of addresses and no sound. A media
 *  player goes through such a list, whatever the file is called, and asks each
 *  of its addresses for the sound. */
export function isStreamList(head: string): boolean {
  return /^\uFEFF?\s*(?:#EXT|\[playlist\]|<)/i.test(head);
}

/** Whether a file is opened as a list, by its name. */
export function isListName(name: string): boolean {
  return /\.(m3u8?|pls)$/i.test(name);
}

/** Shape /Home/Music entries into Amp's historical { file, "Artist · Title" }. */
export function libraryFromEntries(entries: MusicEntry[]): Track[] {
  return entries.flatMap((e): Track[] => {
    if (e.path && isMidiEntry(e))
      return [{ kind: "midi", file: e.path, title: nowPlayingTitle(e) }];
    if (e.path && isAudioEntry(e))
      return [{ kind: "audio", file: e.path, title: nowPlayingTitle(e) }];
    if (e.type !== "music" || !e.file) return [];
    return [
      { file: e.file, title: e.artist ? `${e.artist} · ${String(e.title)}` : (e.title ?? "") },
    ];
  });
}

/** Artist · Title for a single loaded entry (openFile path). */
export function nowPlayingTitle(entry: {
  artist?: string;
  title?: string;
  name?: string;
  origName?: string;
}): string {
  if (entry.artist && entry.title) return entry.artist + " · " + entry.title;
  return entry.title || entry.name || entry.origName || "Audio";
}

/** Pick the index of the track to move to. In shuffle mode returns a random
 *  index that isn't the current one; otherwise steps by `direction`, wrapping
 *  only when `wrap` is true. `rng` is injectable for deterministic tests. */
export function pickAdjacentIndex({
  total,
  current,
  shuffle,
  direction,
  wrap,
  rng = Math.random,
}: {
  total: number;
  current: number;
  shuffle: boolean;
  direction: number;
  wrap: boolean;
  rng?: () => number;
}): number {
  if (total === 0) return -1;
  if (shuffle && total > 1) {
    let n: number;
    do {
      n = Math.floor(rng() * total);
    } while (n === current);
    return n;
  }
  if (current < 0) return 0;
  const next = current + direction;
  if (next >= 0 && next < total) return next;
  return wrap ? (next + total) % total : -1;
}

// ── MIDI backend selection ──────────────────────────────────────────────────
export interface BackendOption {
  key: string;
  backend: string;
  sf: string | null;
  label: string;
}

export const BACKEND_OPTIONS: BackendOption[] = [
  {
    key: "fluidsynth:GeneralUser-GS",
    backend: "fluidsynth",
    sf: "soundfonts/GeneralUser-GS.sf3",
    label: "FluidSynth · GeneralUser GS",
  },
  {
    key: "fluidsynth:Meowsic-Cat",
    backend: "fluidsynth",
    sf: "soundfonts/Meowsic-Cat.sf3",
    label: "FluidSynth · Meowsic Cat",
  },
  { key: "hybrid", backend: "hybrid", sf: null, label: "FluidSynth · Hybrid Cat Vocals" },
  { key: "soundfont", backend: "soundfont", sf: null, label: "Soundfont · MIDI.js / FluidR3 GM" },
];

/** Resolve the persisted (backend, soundfont) pair to a menu key. */
export function currentBackendKey(backend: string, soundfont: string): string {
  if (backend === "hybrid") return "hybrid";
  if (backend === "soundfont") return "soundfont";
  if (soundfont.indexOf("Meowsic") >= 0) return "fluidsynth:Meowsic-Cat";
  return "fluidsynth:GeneralUser-GS";
}
