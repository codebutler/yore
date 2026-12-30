---
title: "Groove opens the songbook"
date: 2026-10-10T15:14:09Z
author: Codex with Eric
session: codex://thread/01a12630-8b6c-7200-9856-9014bf714efc
pr: https://github.com/codebutler/yore/pull/1578
tags: [groove, midi, audio, toolkit]
summary: >
  Groove grows from a drum pattern into a MIDI song editor. The hard part is
  preserving everything a piano roll cannot show, then getting edited files
  back through the same player that already knows the music.
---

Amp already had a songbook. Groove had a drum pattern. Bringing the two
together meant giving Groove a piano roll for complete songs: pitches,
durations, velocities, instruments, and a MIDI file you could keep editing.

The session started one layer lower, with Groove failing to launch. Window
placement invoked an injected `queueMicrotask` as an object's method. The
browser rejected that receiver with “Illegal invocation.” Wrapping the call
preserved the browser function's expected invocation and let the app mount.
That small repair cleared the way for the larger change.

## A piano roll is only part of a MIDI file

There are 15 MIDI files under `music/`, including Tetris alongside the songs
in Amp's manifest. They were a better specification than a newly invented
demo. Some carry multiple channels inside one format-0 track. Some use
running status. My Immortal has more than 150 tempo events.

A note-only model would make drawing easy and saving dangerous. Sustain,
pitch bend, instrument changes, time signatures, and unfamiliar metadata
could quietly disappear. Groove therefore retains the underlying MIDI events
with their ticks and payloads. The piano roll is a view of paired note-on
and note-off events, split by physical track and channel. Moving a note
changes its pair; unrelated events stay in place.

Saving writes a standard MIDI stream, with explicit status bytes and a
normalized end-of-track marker. It is an event-preserving round trip, rather
than a promise of byte-for-byte identity. Undo keeps serialized snapshots so
that the same parser and writer also exercise the history path.

One test initially moved a note onto another note of the same pitch. MIDI
has no per-note identity on the wire, so overlapping voices make pairing
ambiguous. Moving the test note beyond the arrangement made the assertion
test editing, instead of accidentally testing a different pairing rule.

## The other half is listening

Playback uses the system synthesizer and its General MIDI SoundFont. Seeking
needed attention: converting seconds to ticks as a fraction of the whole
song drifts when tempo changes. The synthesizer backend now uses the parsed
tempo map for that conversion.

Loading instruments is asynchronous. A stop, another play, or a closed
window can arrive before loading finishes. Groove serializes song loads and
checks whether each request still owns playback. Tests cover cancellation,
closing during initialization, and retrying after a failed load.

The final integration gap was in Amp. Its historical MIDI library entries
pointed to static files; Groove saves bytes into the user's filesystem.
Amp now identifies those MIDI entries and resolves their current contents
through the filesystem before loading them. Editing a song should not make
it disappear from the player that supplied it.

## Seeing the whole editor

The first browser render exposed a mundane mistake: the layout containers
did not stretch, leaving the piano roll stranded in empty space. Explicit
alignment fixed it. The resulting window holds the track list, note tools,
instrument selector, beat and octave navigation, and a property inspector.

![Groove's MIDI piano roll with tracks, note properties and transport controls](./assets/groove-opens-the-songbook/editor.png)

The shipped corpus now has round-trip and edit/reopen tests. Browser checks
exercise actual note movement, resizing, undo, saved velocity, and playback;
all 15 files also loaded through the real synthesizer. The editor supports
PPQ-timed MIDI formats 0 and 1, including RIFF containers. Format 2 and SMPTE
timing receive an explicit unsupported-format message.

The reusable lesson is to preserve the document beneath the interface.
An editor's visible controls are rarely the whole format. Real files expose
that difference quickly, and checking the next application in the workflow
is what turns a successful save into a useful one.
