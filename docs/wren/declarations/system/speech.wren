// import "system/speech" for …
//
// Generated from the TypeScript source by bun run build:wren-bindings:
// body-less annotated Wren, for reading. The VM never compiles it.

record AlertPrefsPatch {
  phraseOn as Bool or Null
  phrase as String or Null
  textOn as Bool or Null
  delaySeconds as Num or Null
}

record SayOptions {
  voice as String or Null
  rate as Num or Null
}

// Speaks text aloud in one of the desktop's voices: SAM, eSpeak, DECtalk,
// SVOX Pico, Flite, MacinTalk.
class Speech {
  // The voice a new program speaks in unless Settings says otherwise.
  static DEFAULT_VOICE = "espeak"

  // The slowest speaking rate: half speed.
  static RATE_MIN = 0.5

  // The fastest speaking rate: twice as fast.
  static RATE_MAX = 2

  // Every voice, grouped by family in the desktop's order.
  static voiceGroups() as List(of VoiceGroup)

  // Every voice the desktop can speak in.
  static voices() as List(of VoiceInfo)

  // The voice Settings ▸ Speech chose for the desktop.
  static preferredVoice() as String

  // Chooses the desktop's voice (an id from `voices`; an unknown one picks
  // the first).
  static setPreferredVoice(id as String)

  // `rate` kept between `RATE_MIN` and `RATE_MAX` (1 when it is not a
  // number).
  static clampRate(rate as Num) as Num

  // The speaking rate Settings ▸ Speech chose: 1 is a voice's natural pace.
  static preferredRate() as Num

  // Chooses the desktop's speaking rate (kept between `RATE_MIN` and
  // `RATE_MAX`).
  static setPreferredRate(rate as Num)

  // Makes a Voice in the desktop's voice and rate; it goes when the program
  // ends.
  static createVoice() as Voice

  // Says `text` once, and returns when it has been said: true, or false when
  // there was nothing to say.
  static say(text as String) as Bool

  // Says `text` once, and returns when it has been said: true, or false when
  // there was nothing to say.
  static say(text as String, options as SayOptions) as Bool

  // `text` in pieces a voice can say one at a time: whole paragraphs,
  // sentences packed up to `maxLen` characters.
  static splitIntoChunks(text as String) as List(of String)

  // `text` in pieces a voice can say one at a time: whole paragraphs,
  // sentences packed up to `maxLen` characters.
  static splitIntoChunks(text as String, maxLen as Num) as List(of String)

  // How alert dialogs are announced aloud now.
  static alertPrefs() as AlertPrefs

  // Changes how alert dialogs are announced (remembered); it answers the
  // settings now.
  static setAlertPrefs(patch as AlertPrefsPatch) as AlertPrefs

  // The phrases an alert may begin with ("random" picks one each time).
  static alertPhrases() as List(of String)
}

// A family of voices, for a menu with one heading per family.
class VoiceGroup {
  // The family's name ("SAM").
  group as String

  // Its voices, in the desktop's order.
  voices as List(of VoiceInfo)
}

// One voice the desktop can speak in.
class VoiceInfo {
  // Its id: what `Voice.voice` and `setPreferredVoice` take.
  id as String

  // Its name in a menu ("eSpeak — whisper").
  label as String

  // Its family ("eSpeak").
  group as String

  // Its name under a heading that already names the family ("whisper").
  short as String

  // The phrase it was demonstrated with, when it has one (MacinTalk's).
  demo as String or Null
}

// A voice a program keeps: speak with it, pick its voice and rate, hear when
// it starts and ends.
class Voice {
  // The voice it speaks in (an id from `Speech.voices`). Changing it loads
  // the new one on the next `speak`.
  voice as String

  // The voice it speaks in (an id from `Speech.voices`). Changing it loads
  // the new one on the next `speak`.
  voice=(value as String)

  // How fast it speaks, from `Speech.RATE_MIN` to `RATE_MAX` (1: the voice's
  // own pace).
  rate as Num

  // How fast it speaks, from `Speech.RATE_MIN` to `RATE_MAX` (1: the voice's
  // own pace).
  rate=(value as Num)

  // Whether it is speaking.
  speaking as Bool // read-only

  // Speaks `text`, and returns once it has been said (true), or false when
  // there was nothing to say or it was cut off.
  speak(text as String) as Bool

  // Readies the sound from a click, so the first words are not held back.
  unlock()

  // Stops speaking now (`speak` returns).
  stop()

  // How much of what it is saying has been said, from 0 to 1 (1 when quiet).
  progress() as Num

  // The voice's sound right now: samples from 0 to 255, silence at 128 (empty
  // before it first speaks).
  waveform() as List(of Num)

  // Stops it and lets its sound go; it cannot speak after.
  dispose()

  // Fires when it starts working out how to say something (the voice may load
  // first).
  onPrepare(fn as Fn(VoicePrepareEvent))

  // Fires when the words start, with how long they last in seconds.
  onStart(fn as Fn(VoiceStartEvent))

  // Fires when it has finished saying something, or was stopped.
  onEnd(fn as Fn(VoiceEndEvent))
}

// How alert dialogs are announced aloud (Settings ▸ Speech ▸ Alerts).
class AlertPrefs {
  // Whether a phrase is spoken ("Alert!") before the alert.
  phraseOn as Bool

  // The phrase: "random" or one of `alertPhrases()`.
  phrase as String

  // Whether the alert's own text is spoken.
  textOn as Bool

  // Seconds to wait after the alert opens before speaking (none if it is
  // closed by then).
  delaySeconds as Num
}

// What a Voice's Prepare event carries.
class VoicePrepareEvent(of T as Voice) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Voice's Start event carries.
class VoiceStartEvent(of T as Voice) {
  // Fires when the words start, with how long they last in seconds.
  duration as Num

  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}

// What a Voice's End event carries.
class VoiceEndEvent(of T as Voice) {
  // The object the event happened to: the one whose handler or block it is.
  source as T or Null
}
