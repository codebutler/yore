// import "system/audio" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record BeepOptions {
  freq as Num or Null
  duration as Num or Null
  volume as Num or Null
  type as "sine" or "square" or "sawtooth" or "triangle" or Null
  decay as Num or Null
}

record PlayOptions {
  volume as Num or Null
  loop as Bool or Null
  rate as Num or Null
  at as Num or Null
}

record SongOptions {
  loop as Bool or Null
  fromSeconds as Num or Null
}

record ToneFilter {
  type as "lowpass" or "highpass" or "bandpass"
  freq as Num
  endFreq as Num or Null
  q as Num or Null
}

record ToneOptions {
  freq as Num or Null
  endFreq as Num or Null
  duration as Num or Null
  volume as Num or Null
  type as "sine" or "square" or "sawtooth" or "triangle" or "noise" or Null
  decay as Num or Null
  at as Num or Null
  noise as "white" or "pink" or Null
  filter as ToneFilter or Null
}

// The desktop's sound: the master volume every program plays at, mute, and
// the system beep.
class Audio {
  // The master volume, from 0 (silent) to 1, whether or not sound is muted.
  static masterVolume() as Num

  // Whether the desktop's sound is muted.
  static isMuted() as Bool

  // Sets the master volume, from 0 (silent) to 1; a value outside is clamped.
  static setMasterVolume(v as Num)

  // Mutes the desktop's sound, or turns it back on.
  static setMuted(m as Bool)

  // Plays the system beep: a short tone at the master volume (silent when
  // muted).
  static beep()

  // Plays the system beep: a short tone at the master volume (silent when
  // muted).
  static beep(options as BeepOptions)

  // The audio clock, in seconds: the time `tone`'s `at` and `play`'s `at` are
  // given in.
  static now() as Num

  // Plays one synthesized note on the desktop's sound, now or at a time on
  // the `now()` clock.
  static tone()

  // Plays one synthesized note on the desktop's sound, now or at a time on
  // the `now()` clock.
  static tone(options as ToneOptions)

  // A frequency snapshot of everything the desktop is playing: 64 levels from
  // 0 to 255, bass first.
  static spectrum() as List(of Num)

  // A snapshot of the sound's shape (the waveform): 2048 samples from 0 to
  // 255, silence at 128.
  static waveform() as List(of Num)

  // Plays a sound file's bytes (WAV, MP3, OGG, FLAC, AAC) on the desktop's
  // sound.
  static play(bytes as Bytes) as Sound

  // Plays a sound file's bytes (WAV, MP3, OGG, FLAC, AAC) on the desktop's
  // sound.
  static play(bytes as Bytes, options as PlayOptions) as Sound

  // Opens a stream of samples at `sampleRate` (per second) with 1 or 2
  // channels; it closes when the program ends.
  static stream(sampleRate as Num, channels as Num) as SoundStream

  // Starts a General MIDI synthesizer; loading its SoundFont takes a moment
  // the first time.
  static synth() as Synth

  // The address of the SoundFont MIDI playback uses (Settings chooses it).
  static soundFontUrl() as String
}

// A sound file `Audio.play` is playing: stop it, or hear when it ends.
class Sound {
  // Its length in seconds, one pass.
  duration as Num // read-only

  // Whether it is still playing (or waiting for its `at`).
  playing as Bool // read-only

  // Stops it now.
  stop()

  // It finished, or was stopped.
  onEnded(fn as Fn(SoundEndedEvent))
}

// Samples a program makes itself, played one block after another with no
// gaps: a synthesizer, an emulator's sound.
class SoundStream {
  // Samples per second.
  sampleRate as Num // read-only

  // 1 for mono, 2 for stereo.
  channels as Num // read-only

  // Queues a block of samples, each from -1 to 1, after what is already
  // queued.
  write(samples as List(of Num))

  // Stops taking samples (what is queued still plays out).
  close()
}

// A General MIDI synthesizer (the SoundFont Settings chose): play notes on
// it, or a whole MIDI song.
class Synth {
  // Whether a song is playing.
  playing as Bool // read-only

  // How far into the song it is, in seconds.
  position as Num // read-only

  // The song's length in seconds (0 with none).
  duration as Num // read-only

  // Starts `note` (0 to 127; 60 is middle C) on `channel` (0 to 15) at
  // `velocity` (1 to 127).
  noteOn(channel as Num, note as Num)

  // Starts `note` (0 to 127; 60 is middle C) on `channel` (0 to 15) at
  // `velocity` (1 to 127).
  noteOn(channel as Num, note as Num, velocity as Num)

  // Releases `note` on `channel`.
  noteOff(channel as Num, note as Num)

  // Gives `channel` the General MIDI instrument `program` (0 to 127: 0 piano,
  // 24 guitar, 40 violin…).
  program(channel as Num, program as Num)

  // Releases every note on every channel.
  allNotesOff()

  // Plays a MIDI song from its bytes (a `.mid` file), from its first note.
  playSong(song as Bytes)

  // Plays a MIDI song from its bytes (a `.mid` file), from its first note.
  playSong(song as Bytes, options as SongOptions)

  // Pauses the song where it is; `resumeSong` goes on from there.
  pauseSong()

  // Goes on with a paused song (nothing happens with none, or while it
  // plays).
  resumeSong()

  // Stops the song (notes played with noteOn go on).
  stopSong()

  // Stops everything and lets the synthesizer go; it cannot play after.
  close()

  // A song played to its end (not a looping one, and not one stopped).
  onSongEnded(fn as Fn(SynthSongEndedEvent))

  // The song stopped by itself; `reason` says why ("No sound output. …"). A
  // looping song starts again when the computer has a sound output.
  onSongFailed(fn as Fn(SynthSongFailedEvent))
}

// What a Sound's Ended event carries.
class SoundEndedEvent(of T as Sound) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Synth's SongEnded event carries.
class SynthSongEndedEvent(of T as Synth) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Synth's SongFailed event carries.
class SynthSongFailedEvent(of T as Synth) {
  // The song stopped by itself; `reason` says why ("No sound output. …"). A
  // looping song starts again when the computer has a sound output.
  reason as String

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
