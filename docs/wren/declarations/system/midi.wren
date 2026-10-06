// import "system/midi" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

// A MIDI file's own tracks and notes, read without playing it.
class Midi {
  // Reads a Standard MIDI File's tracks and notes, without playing it.
  static parse(bytes as Bytes) as MidiFile
}

// A parsed Standard MIDI File: its tracks and their notes.
class MidiFile {
  // Its tracks.
  tracks as List(of MidiTrack)

  // Its length in seconds.
  duration as Num
}

// One instrument's notes inside a MIDI file.
class MidiTrack {
  // Its name, or "" with none.
  name as String

  // Its General MIDI instrument (0 to 127; 0 is piano) — see `Synth.program`
  // (sdk/system/audio.ts).
  instrument as Num

  // The instrument's name ("Acoustic Grand Piano"), or "" with none.
  instrumentName as String

  // Whether this is the drum kit (channel 9): its notes are drums, not
  // pitches.
  percussion as Bool

  // Its notes, earliest first.
  notes as List(of MidiNote)
}

// One played note inside a MIDI track.
class MidiNote {
  // When it starts, in seconds from the song's beginning.
  time as Num

  // How long it sounds, in seconds.
  duration as Num

  // The note number (0 to 127; 60 is middle C) — see `Synth.noteOn`
  // (sdk/system/audio.ts).
  note as Num

  // Its name ("C4").
  name as String

  // How hard it was struck, 0 to 1.
  velocity as Num
}
