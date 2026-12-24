// Audio POLICY: the desktop-wide master volume/mute preference (persisted +
// mirrored on the bus) and the system beep.
//
// Portable playback operations live in sdk/platform/audio.ts. The selected
// output host owns native PCM; browser and graph-worker composition explicitly
// bind the Web Audio realization in sdk/platform/web-audio.ts. This policy
// module keeps preferences and public playback lifetimes without importing a
// graph implementation. The volume state and its bus property are
// audio/internal/volume.ts.
//
// MIDI implementations are supplied through the platform synth factory. The
// public Synth owns song and note lifetimes; the bound implementation owns
// SoundFont loading and its graph resources.

/**
 * The desktop's sound: the master volume every program plays at, mute, and
 * the system beep.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * Audio.beep()
 * System.print(Audio.masterVolume() <= 1) //> true
 * ```
 *
 * @wren-service
 */

import { requiredValue as checkedInvariant } from "../platform/required-value.ts";
import { readLocalStorage } from "../platform/storage.ts";
import {
  audioNow,
  resumeAudio,
  createPcmPlayer,
  ensureAudio,
  playEncodedSound,
  playSystemTone,
  readFrequencyData,
  readWaveData,
  whenSoundOutput,
  type SoundPlayback,
} from "../platform/audio.ts";
import { NoSoundOutputError } from "../platform/audio-host.ts";
import { createMidiSynthBackend, type MidiSynthBackend } from "../platform/midi-synth.ts";
import { ensureMidiParser, parseMidi } from "../platform/vendors/midi-parser.ts";
import { firstNoteSec, startPlaybackLoop, unwrapRiffMidi } from "./midi-playback.ts";
import { mutedNow, storeMuted, storeVolume, volumeNow } from "./audio/internal/volume.ts";
import { audioWorkerTransport } from "./audio/internal/transport.ts";

/**
 * The master volume, from 0 (silent) to 1, whether or not sound is muted.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * var v = Audio.masterVolume()
 * System.print(v >= 0 && v <= 1) //> true
 * ```
 *
 * @wren-name masterVolume
 */
export function getMasterVolume(): number {
  return volumeNow();
}

/**
 * Whether the desktop's sound is muted.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * System.print(Audio.isMuted() is Bool) //> true
 * ```
 */
export function isMuted(): boolean {
  return mutedNow();
}

/**
 * Sets the master volume, from 0 (silent) to 1; a value outside is clamped.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * Audio.setMasterVolume(0.5)
 * System.print(Audio.masterVolume()) //> 0.5
 * ```
 */
export function setMasterVolume(v: number): void {
  storeVolume(v);
}

/** The system beep's tone: its pitch, length, loudness, waveform and decay. */
export interface BeepOptions {
  freq?: number;
  duration?: number;
  volume?: number;
  type?: "sine" | "square" | "sawtooth" | "triangle";
  decay?: number;
}

/**
 * Mutes the desktop's sound, or turns it back on.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * Audio.setMuted(true)
 * System.print(Audio.isMuted()) //> true
 * Audio.setMuted(false)
 * ```
 */
export function setMuted(m: boolean): void {
  storeMuted(m);
}

/**
 * Plays the system beep: a short tone at the master volume (silent when
 * muted).
 *
 * With no options it is the classic flat square beep. `freq` (Hz), `duration`
 * (seconds), `volume` (0 to 1, before the master volume) and `type` ("sine",
 * "square", "sawtooth", "triangle") shape it; `decay` (seconds) makes a smooth
 * ding instead — a brief attack into an exponential fade, whose length replaces
 * `duration`. It is safe before any click has unlocked audio: the browser
 * holds it until the next one.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * Audio.beep()
 * Audio.beep({"freq": 440, "type": "sine", "decay": 0.4})
 * ```
 */
export function beep({
  freq = 880,
  duration = 0.12,
  volume = 0.05,
  type = "square" as "sine" | "square" | "sawtooth" | "triangle",
  decay = 0,
}: BeepOptions = {}): void {
  const remote = audioWorkerTransport();
  if (remote) {
    remote.beep({ freq, duration, volume, type, decay });
    return;
  }
  playSystemTone({ frequency: freq, duration, volume, waveform: type, decay });
}

/**
 * The audio clock, in seconds: the time `tone`'s `at` and `play`'s `at` are given in.
 *
 * It runs smoothly and exactly, however busy the program is, so a rhythm
 * scheduled a little ahead on it keeps time where a timer would drift. 0
 * before any sound has played.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * var t = Audio.now()
 * Audio.tone({"freq": 440, "at": t + 0.1})
 * Audio.tone({"freq": 660, "at": t + 0.2})
 * System.print(Audio.now() >= 0) //> true
 * ```
 */
export function now(): number {
  const remote = audioWorkerTransport();
  if (remote?.now) return remote.now();
  ensureAudio();
  return audioNow();
}

/** How a tone sounds, and when. */
export interface ToneOptions {
  /** Its pitch in Hz (for noise, the high-pass cutoff), 440 when none. */
  readonly freq?: number;
  /** Glide (exponentially) to this pitch over the tone's length. */
  readonly endFreq?: number;
  /** Seconds it lasts at full volume (0.2 when none); `decay` replaces it. */
  readonly duration?: number;
  /** How loud, from 0 to 1 before the master volume (0.3 when none). */
  readonly volume?: number;
  /** The waveform; "noise" is white noise, for drums and wind. */
  readonly type?: "sine" | "square" | "sawtooth" | "triangle" | "noise";
  /** Seconds of smooth fade after a brief attack: a pluck or a drum hit. */
  readonly decay?: number;
  /** When it starts, on the `now()` clock (right away when none or past). */
  readonly at?: number;
  /** A noise tone's colour: "white" (flat, the default) or "pink" (softer
   *  highs: rain, paper, wind). */
  readonly noise?: "white" | "pink";
  /** A filter it plays through (a noise tone's then replaces the high-pass
   *  at `freq`): a band-passed flip of a card, a low-passed vent. */
  readonly filter?: ToneFilter;
}

/** A filter a tone plays through, gliding to `endFreq` when given one. */
export interface ToneFilter {
  /** "lowpass" keeps what is below `freq`, "highpass" what is above,
   *  "bandpass" what is near it. */
  readonly type: "lowpass" | "highpass" | "bandpass";
  /** Its cutoff (or centre) in Hz. */
  readonly freq: number;
  /** Glide (exponentially) to this cutoff over the tone's length. */
  readonly endFreq?: number;
  /** Its resonance, 1 when none: narrower and peakier as it grows. */
  readonly q?: number;
}

/**
 * Plays one synthesized note on the desktop's sound, now or at a time on the `now()` clock.
 *
 * A step sequencer schedules each step a little ahead with `at`; a kick drum
 * is a sine that glides down (`endFreq`) and decays, a hi-hat is short
 * `noise` with a high cutoff.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * var t = Audio.now()
 * Audio.tone({"freq": 140, "endFreq": 45, "decay": 0.3, "type": "sine", "volume": 0.8, "at": t})
 * Audio.tone({"freq": 7000, "decay": 0.05, "type": "noise", "at": t + 0.25})
 * // A card flipping: pink noise through a band-pass.
 * Audio.tone({"type": "noise", "noise": "pink", "decay": 0.14, "volume": 0.4,
 *   "filter": {"type": "bandpass", "freq": 3500, "q": 1.2}})
 * ```
 */
export function tone({
  freq = 440,
  endFreq,
  duration = 0.2,
  volume = 0.3,
  type = "sine",
  decay = 0,
  at,
  noise,
  filter,
}: ToneOptions = {}): void {
  if (filter && !(filter.freq > 0)) throw new Error("tone: a filter's freq must be above 0.");
  const remote = audioWorkerTransport();
  if (remote) {
    remote.tone({
      freq,
      ...(endFreq !== undefined ? { endFreq } : {}),
      duration,
      volume,
      type,
      decay,
      ...(at !== undefined ? { at } : {}),
      ...(noise !== undefined ? { noise } : {}),
      ...(filter !== undefined ? { filter } : {}),
    });
    return;
  }
  playSystemTone({
    frequency: freq,
    duration,
    volume,
    waveform: type,
    decay,
    ...(endFreq !== undefined ? { endFrequency: endFreq } : {}),
    ...(at !== undefined ? { at } : {}),
    ...(noise ? { noise } : {}),
    ...(filter
      ? {
          filter: {
            type: filter.type,
            frequency: filter.freq,
            ...(filter.endFreq !== undefined ? { endFrequency: filter.endFreq } : {}),
            ...(filter.q !== undefined ? { q: filter.q } : {}),
          },
        }
      : {}),
  });
}

/**
 * A frequency snapshot of everything the desktop is playing: 64 levels from 0 to 255, bass first.
 *
 * Read it on each frame of a visualiser.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * System.print(Audio.spectrum().count) //> 64
 * ```
 */
export function spectrum(): number[] {
  const remote = audioWorkerTransport();
  if (remote?.spectrum) return remote.spectrum();
  ensureAudio();
  return [...(readFrequencyData() ?? [])];
}

/**
 * A snapshot of the sound's shape (the waveform): 2048 samples from 0 to 255, silence at 128.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * System.print(Audio.waveform().count) //> 2048
 * ```
 */
export function waveform(): number[] {
  const remote = audioWorkerTransport();
  if (remote?.waveform) return remote.waveform();
  ensureAudio();
  return [...(readWaveData() ?? [])];
}

/** How a sound file plays. */
export interface PlayOptions {
  /** How loud, from 0 to 1 before the master volume (1 when none). */
  readonly volume?: number;
  /** Start over each time it ends, until stopped. */
  readonly loop?: boolean;
  /** Playback speed (1 when none; 2 is twice as fast and an octave up). */
  readonly rate?: number;
  /** When it starts, on the `now()` clock (right away when none or past). */
  readonly at?: number;
  /** Stops it when aborted (its program ended). */
  readonly signal?: AbortSignal;
}

let sound: (playback: SoundPlayback) => Sound;

/**
 * A sound file `Audio.play` is playing: stop it, or hear when it ends.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * import "system/audio" for Audio
 * var s = Audio.play(Files.readBlob(Files.folder("music") + "/chime.wav"))
 * s.onEnded {|e| System.print("done") }
 * System.print(s.duration > 0) //> true
 * s.stop()
 * //> done
 * ```
 */
export class Sound {
  readonly #playback: SoundPlayback;
  #playing = true;

  static {
    sound = (playback) => new Sound(playback);
  }

  private constructor(playback: SoundPlayback) {
    this.#playback = playback;
    void playback.ended.then(() => {
      this.#playing = false;
    });
  }

  /** Its length in seconds, one pass. */
  get duration(): number {
    return this.#playback.duration;
  }

  /** Whether it is still playing (or waiting for its `at`). */
  get playing(): boolean {
    return this.#playing;
  }

  /** Stops it now. */
  stop(): void {
    this.#playback.stop();
  }

  /** It finished, or was stopped. */
  onEnded(handler: () => void): void {
    void this.#playback.ended.then(handler);
  }
}

/**
 * Plays a sound file's bytes (WAV, MP3, OGG, FLAC, AAC) on the desktop's sound.
 *
 * Read the bytes with `Files.readBlob` or `Http.fetch(url).bytes()`. Bytes
 * that are not a sound the browser can decode are an error. The sound stops
 * when the program ends.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * import "system/audio" for Audio
 * var s = Audio.play(Files.readBlob(Files.folder("music") + "/chime.wav"), {"volume": 0.5})
 * System.print(s.playing) //> true
 * s.stop()
 * ```
 */
export async function play(bytes: Uint8Array, options: PlayOptions = {}): Promise<Sound> {
  const { signal, ...rest } = options;
  const playback = await playEncodedSound(bytes, rest);
  if (signal?.aborted) playback.stop();
  else
    signal?.addEventListener(
      "abort",
      () => {
        playback.stop();
      },
      { once: true },
    );
  return sound(playback);
}

let soundStream: (sampleRate: number, channels: number, signal?: AbortSignal) => SoundStream;

/**
 * Samples a program makes itself, played one block after another with no gaps: a synthesizer, an emulator's sound.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * var out = Audio.stream(8000, 1)
 * var block = (0...800).map {|i| (i * 440 * 2 * Num.pi / 8000).sin * 0.2 }.toList
 * out.write(block)
 * System.print(out.channels) //> 1
 * out.close()
 * ```
 */
export class SoundStream {
  readonly #player = createPcmPlayer();
  readonly #rate: number;
  readonly #channels: number;
  #open = true;

  static {
    soundStream = (rate, channels, signal) => new SoundStream(rate, channels, signal);
  }

  private constructor(sampleRate: number, channels: number, signal?: AbortSignal) {
    if (!(sampleRate >= 3000 && sampleRate <= 192000))
      throw new Error("Audio.stream takes a sample rate from 3000 to 192000.");
    if (!(channels === 1 || channels === 2))
      throw new Error("Audio.stream takes 1 (mono) or 2 (stereo) channels.");
    this.#rate = sampleRate;
    this.#channels = channels;
    signal?.addEventListener(
      "abort",
      () => {
        this.close();
      },
      { once: true },
    );
  }

  /** Samples per second. */
  get sampleRate(): number {
    return this.#rate;
  }

  /** 1 for mono, 2 for stereo. */
  get channels(): number {
    return this.#channels;
  }

  /**
   * Queues a block of samples, each from -1 to 1, after what is already queued.
   *
   * Stereo samples alternate left and right. A block that arrives when half a
   * second is already queued is dropped, so a stream never falls behind.
   */
  write(samples: number[]): void {
    if (!this.#open || !samples.length) return;
    const n = Math.floor(samples.length / this.#channels);
    const channels = Array.from({ length: this.#channels }, () => new Float32Array(n));
    for (let i = 0; i < n; i++)
      for (let c = 0; c < this.#channels; c++)
        checkedInvariant(channels[c], "required channels[c]")[i] = Math.max(
          -1,
          Math.min(1, samples[i * this.#channels + c] ?? 0),
        );
    this.#player.play(this.#rate, channels);
  }

  /** Stops taking samples (what is queued still plays out). */
  close(): void {
    this.#open = false;
  }
}

/**
 * Opens a stream of samples at `sampleRate` (per second) with 1 or 2 channels; it closes when the program ends.
 */
export function stream(
  sampleRate: number,
  channels: number,
  options: { signal?: AbortSignal } = {},
): SoundStream {
  return soundStream(sampleRate, channels, options.signal);
}

/** How a synthesizer plays a song. */
export interface SongOptions {
  /** Start over each time it ends, until stopped. */
  readonly loop?: boolean;
  /** Start at this position in seconds; omitted: just before the first note. */
  readonly fromSeconds?: number;
}

let makeSynth: (backend: MidiSynthBackend) => Synth;

/**
 * A General MIDI synthesizer (the SoundFont Settings chose): play notes on it, or a whole MIDI song.
 *
 * Sixteen channels, each with one of the 128 General MIDI instruments
 * (`program`); channel 9 is the drum kit, where each note is a drum. It
 * stops when the program ends.
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * var s = Audio.synth()
 * s.program(0, 0)         // piano
 * s.noteOn(0, 60, 100)    // middle C
 * s.noteOff(0, 60)
 * s.close()
 * ```
 */
export class Synth {
  readonly #backend: MidiSynthBackend;
  #song: { duration: number; skip: number; loop: boolean } | null = null;
  #watch: { stop(): void } | null = null;
  readonly #ended: (() => void)[] = [];
  readonly #failed: ((reason: string) => void)[] = [];
  /** Stops waiting for a sound output, while a looping song does. */
  #unwait: (() => void) | null = null;
  #request = 0;
  /** Counts what ends a start that is still on its way: a pause, a stop, a
   *  later start. */
  #starts = 0;
  /** The song is not to be heard, though it may only be on its way yet. */
  #paused = false;
  /** Where the song is to begin, until it has. */
  #from: number | null = null;
  #closed = false;

  static {
    makeSynth = (backend) => new Synth(backend);
  }

  private constructor(backend: MidiSynthBackend) {
    this.#backend = backend;
    backend.onSongFailed = (error) => {
      this.#songFailed(error);
    };
  }

  #songFailed(error: unknown): void {
    this.#halt();
    const song = this.#song;
    // Music that goes round has no moment it is too late for.
    if (song?.loop && error instanceof NoSoundOutputError) {
      const at = this.#backend.getPositionSec();
      this.#unwait = whenSoundOutput(() => {
        this.#unwait = null;
        if (this.#song === song) this.#startAgain(at);
      });
    }
    const reason = error instanceof Error ? error.message : String(error);
    for (const fn of this.#failed) fn(reason);
  }

  #startAgain(from?: number): void {
    this.#start(from).catch((error: unknown) => {
      console.error("[audio] a song did not start again:", error);
    });
  }

  /** Neither follows a song nor goes on starting or waiting to play one. */
  #halt(): void {
    this.#starts++;
    this.#watch?.stop();
    this.#watch = null;
    this.#unwait?.();
    this.#unwait = null;
  }

  /** Starts `note` (0 to 127; 60 is middle C) on `channel` (0 to 15) at `velocity` (1 to 127). */
  noteOn(channel: number, note: number, velocity = 100): void {
    this.#backend.noteOn(channel, note, velocity);
  }

  /** Releases `note` on `channel`. */
  noteOff(channel: number, note: number): void {
    this.#backend.noteOff(channel, note);
  }

  /** Gives `channel` the General MIDI instrument `program` (0 to 127: 0 piano, 24 guitar, 40 violin…). */
  program(channel: number, program: number): void {
    this.#backend.programChange(channel, program);
  }

  /** Releases every note on every channel. */
  allNotesOff(): void {
    this.#backend.allNotesOff();
  }

  /**
   * Plays a MIDI song from its bytes (a `.mid` file), from its first note.
   *
   * @example
   * ```wren
   * import "system/files" for Files
   * import "system/audio" for Audio
   * var s = Audio.synth()
   * s.playSong(Files.readBlob(Files.folder("music") + "/theme.mid"), {"loop": true})
   * System.print(s.playing) //> true
   * s.stopSong()
   * ```
   */
  async playSong(song: Uint8Array, options: SongOptions = {}): Promise<void> {
    if (this.#closed) throw new Error("This synthesizer is closed.");
    const request = ++this.#request;
    const isClosed = () => this.#closed;
    const isPaused = () => this.#paused;
    this.#halt();
    this.#song = this.#from = null;
    this.#paused = false;
    this.#backend.stop();
    await ensureMidiParser();
    if (request !== this.#request || isClosed()) return;
    const buffer = unwrapRiffMidi(new Uint8Array(song).buffer);
    const midi = parseMidi(buffer);
    await this.#backend.loadMidi(midi, buffer);
    if (request !== this.#request || isClosed()) return;
    const skip = firstNoteSec(midi);
    this.#song = { duration: midi.duration, skip, loop: !!options.loop };
    const from = options.fromSeconds;
    this.#from =
      from === undefined || !Number.isFinite(from)
        ? skip
        : Math.max(0, Math.min(midi.duration, from));
    // Paused while it was loaded: `resumeSong` starts it.
    if (!isPaused()) await this.#start(this.#from);
  }

  async #start(from?: number): Promise<void> {
    const song = this.#song;
    if (!song) return;
    this.#halt();
    const start = this.#starts;
    const isOver = () => this.#starts !== start;
    const at = (this.#from = from ?? song.skip);
    // A context the browser suspended until a click plays once it resumes.
    await resumeAudio().catch(() => {});
    if (isOver()) return;
    await this.#backend.play(at);
    if (isOver()) {
      // It plays all the same: what ended this came before it did.
      if (this.#closed) return;
      if (!this.#song) this.#backend.stop();
      else if (this.#paused) this.#backend.pause();
      return;
    }
    this.#from = null;
    this.#watch = startPlaybackLoop({
      backend: this.#backend,
      midi: song,
      onEnd: () => {
        if (this.#song?.loop) this.#startAgain();
        else {
          this.#backend.stop();
          for (const fn of this.#ended) fn();
        }
      },
    });
  }

  /** Pauses the song where it is; `resumeSong` goes on from there. */
  pauseSong(): void {
    this.#halt();
    this.#paused = true;
    this.#backend.pause();
  }

  /** Goes on with a paused song (nothing happens with none, or while it plays). */
  async resumeSong(): Promise<void> {
    this.#paused = false;
    if (!this.#song || this.#backend.playing) return;
    await this.#start(this.#from ?? this.#backend.getPositionSec());
  }

  /** Stops the song (notes played with noteOn go on). */
  stopSong(): void {
    this.#request++;
    this.#halt();
    this.#song = this.#from = null;
    this.#backend.stop();
  }

  /** Whether a song is playing. */
  get playing(): boolean {
    return this.#backend.playing;
  }

  /** How far into the song it is, in seconds. */
  get position(): number {
    return this.#backend.getPositionSec();
  }

  /** The song's length in seconds (0 with none). */
  get duration(): number {
    return this.#song?.duration ?? 0;
  }

  /** A song played to its end (not a looping one, and not one stopped). */
  onSongEnded(handler: () => void): void {
    this.#ended.push(handler);
  }

  /**
   * The song stopped by itself; `reason` says why ("No sound output. …"). A
   * looping song starts again when the computer has a sound output.
   */
  onSongFailed(handler: (reason: string) => void): void {
    this.#failed.push(handler);
  }

  /** Stops everything and lets the synthesizer go; it cannot play after. */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#request++;
    this.#song = null;
    this.#halt();
    this.#backend.dispose();
  }
}

/**
 * Starts a General MIDI synthesizer; loading its SoundFont takes a moment the first time.
 */
export async function synth(options: { signal?: AbortSignal } = {}): Promise<Synth> {
  const backend = createMidiSynthBackend(soundFontUrl());
  try {
    await backend.init();
  } catch (error) {
    backend.dispose();
    throw error;
  }
  const s = makeSynth(backend);
  if (options.signal?.aborted) s.close();
  else
    options.signal?.addEventListener(
      "abort",
      () => {
        s.close();
      },
      { once: true },
    );
  return s;
}

/**
 * The address of the SoundFont MIDI playback uses (Settings chooses it).
 *
 * @example
 * ```wren
 * import "system/audio" for Audio
 * System.print(Audio.soundFontUrl().endsWith(".sf3")) //> true
 * ```
 */
export function soundFontUrl(): string {
  const stored = readLocalStorage("yore-soundfont") ?? "soundfonts/GeneralUser-GS.sf3";
  return stored.endsWith(".sf2") ? `${stored.slice(0, -4)}.sf3` : stored;
}
