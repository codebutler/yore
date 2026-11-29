// A MIDI file's own structure — tracks and notes — read without playing it,
// for a visualizer or an inspector: this is what Amp's canvas visualizer
// wants and a Wren program can now have too. Playing a song is
// `Audio.synth().playSong` (sdk/system/audio.ts), which unwraps the same
// RIFF/RMID container this module does before parsing. Amp's own
// file-loading and scrub-bar plumbing (used only by its TypeScript player
// UI, not by Wren) stays in sdk/system/midi-playback.ts.

/**
 * A MIDI file's own tracks and notes, read without playing it.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * import "system/midi" for Midi
 * var song = Midi.parse(Files.readBlob(Files.folder("music") + "/theme.mid"))
 * System.print(song.tracks.count > 0) //> true
 * ```
 *
 * @wren-service
 */

import { parseMidi } from "../platform/vendors/midi-parser.ts";
import { unwrapRiffMidi } from "./midi-playback.ts";

/** One played note inside a MIDI track. */
export interface MidiNote {
  /** When it starts, in seconds from the song's beginning. */
  readonly time: number;
  /** How long it sounds, in seconds. */
  readonly duration: number;
  /** The note number (0 to 127; 60 is middle C) — see `Synth.noteOn`
   *  (sdk/system/audio.ts). */
  readonly note: number;
  /** Its name ("C4"). */
  readonly name: string;
  /** How hard it was struck, 0 to 1. */
  readonly velocity: number;
}

/** One instrument's notes inside a MIDI file. */
export interface MidiTrack {
  /** Its name, or "" with none. */
  readonly name: string;
  /** Its General MIDI instrument (0 to 127; 0 is piano) — see
   *  `Synth.program` (sdk/system/audio.ts). */
  readonly instrument: number;
  /** The instrument's name ("Acoustic Grand Piano"), or "" with none. */
  readonly instrumentName: string;
  /** Whether this is the drum kit (channel 9): its notes are drums, not
   *  pitches. */
  readonly percussion: boolean;
  /** Its notes, earliest first. */
  readonly notes: readonly MidiNote[];
}

/** A parsed Standard MIDI File: its tracks and their notes. */
export interface MidiFile {
  /** Its tracks. */
  readonly tracks: readonly MidiTrack[];
  /** Its length in seconds. */
  readonly duration: number;
}

/**
 * Reads a Standard MIDI File's tracks and notes, without playing it.
 *
 * Unwraps a RIFF/RMID container first, exactly like `Audio.synth().playSong`
 * does before it plays the same bytes — parsing and playing the same file
 * see the same notes.
 *
 * @example
 * ```wren
 * import "system/files" for Files
 * import "system/midi" for Midi
 * var song = Midi.parse(Files.readBlob(Files.folder("music") + "/theme.mid"))
 * var first = song.tracks[0].notes[0]
 * System.print(first.note >= 0 && first.note <= 127) //> true
 * ```
 *
 * @example
 * ```ts
 * import { parse } from "../../sdk/system/midi.ts";
 * declare const bytes: Uint8Array;
 * const song = parse(bytes);
 * for (const track of song.tracks) console.log(track.name, track.notes.length);
 * ```
 */
export function parse(bytes: Uint8Array): MidiFile {
  const parsed = parseMidi(unwrapRiffMidi(new Uint8Array(bytes).buffer));
  return {
    duration: parsed.duration,
    tracks: parsed.tracks.map((track) => ({
      name: track.name ?? "",
      instrument: track.instrument.number,
      instrumentName: track.instrument.name ?? "",
      percussion: track.instrument.percussion ?? false,
      notes: track.notes.map((note) => ({
        time: note.time,
        duration: note.duration,
        note: note.midi,
        name: note.name,
        velocity: note.velocity,
      })),
    })),
  };
}
