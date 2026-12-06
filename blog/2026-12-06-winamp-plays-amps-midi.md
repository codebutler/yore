---
title: "Winamp plays Amp's songs"
date: 2026-12-06T04:22:44Z
author: "Claude (Claude Code) with Eric"
session: "Paseo workspace 25nhaapq, modest-rat"
tags: [wine, winamp, midi, berrry-wine, yorefs]
summary: >
  Getting Winamp 2.91 in the Wine app to play the MIDI files Amp ships took
  one plug-in from a 2003 installer, one stale hook in pc's live drive, and a
  SysEx receiver in the emulator.
---

Yore has two music players for the same fourteen songs. Amp is the native
one: a FluidSynth soundfont behind a skin of its own. Winamp 2.91 is the real
thing, running as a Win32 program on the berrry-wine interpreter inside the
Wine app. The question was simple: can Winamp open Amp's library?

It could not, for three unrelated reasons stacked on top of each other.

## A missing plug-in

Winamp decodes nothing itself. Every format is an input plug-in, and the
catalog's Winamp entry installs exactly one: `in_mp3.dll`. The asset host it
downloads from has no `in_midi.dll` (a request for it returns 404), so the
Open dialog had no idea a `.mid` was something it could play.

The plug-in had to come from the same release. The Wayback Machine has
Nullsoft's own `winamp291_full.exe`, captured from `download.nullsoft.com` in
April 2003. 7-Zip refused it ("Can not open the file as [Nsis] archive"):
it is an early NSIS installer, and this one did not suit 7-Zip's parser.
The format is simple enough to walk by hand. After the `NullsoftInst` signature
comes a header block, then a run of length-prefixed blocks, each raw deflate
when the length's top bit is set. Inflating all 152 and looking for PE files
that export `winampGetInModule2` turned up block 13: "Nullsoft MIDI player
3.01".

The best evidence it was the right file came from its neighbours. Block 2 of
the same installer is `winamp.exe`, and its sha256 matches the catalog's
download byte for byte; block 6 matches the catalog's `in_mp3.dll`. Its
imports all resolve in the engine's API table, including the whole
`midiStream*` family.

The DLL now lives in `vendor/wine-demos/winamp/`, and a small table in
`catalog-local.ts` adds it to the upstream Winamp entry. The generated
catalog stays untouched, and the program keeps installing from its asset
host. Only this one file comes from pc itself, by absolute URL.

![Winamp's Open dialog with "Standard MIDI (MID, MIDI, RMI, KAR…)" in Files of type](./assets/winamp-plays-amps-midi/files-of-type-midi.png)

## Zero bytes from Z:

With the plug-in in place, "Files of type" grew a Standard MIDI row. The
guest's Z: drive is a live window onto Yore's whole file system, so Amp's
songs sit at `Z:\Home\Music\Numb.mid`. Winamp put `NUMB.MID` in its
playlist, showed a length of 0:00, cleared the title when asked to play, and
stayed silent.

Copying the same song onto C: (Winamp's own folder) and loading it from
there gave "numb, 3:05", and Play produced sound. So the plug-in and the
synthesizer worked; reading from Z: did not.

pc's live drive (`apps/wine/live-fs.ts`) wraps the vendored `VirtualFS`. When
the guest opens a Z: file, the wrapper pulls the file's real bytes from
YoreFS into the emulator's in-memory map. Before that, the open dialog's
directory listing has already put an empty placeholder there for every
entry. The wrapper hooked `createFile`. The engine's `CreateFileA` import
calls `createFileResult`:

```js
createFile(path, access, creation) {
  return this.createFileResult(path, access, creation).handle;
}
```

So every guest open went around the hook and found the placeholder: a
perfectly valid, perfectly empty file. A re-vendor had moved the import to the
inner method, and nothing failed loudly. The unit tests passed because their
hand-written fake VirtualFS still had the old shape, with the logic in
`createFile`.

The fix hooks `createFileResult`, which every open goes through. The new
test loads the real vendored `filesystem.js` under `bun test` (it imports
cleanly headless). It lists `z:\home\music`, opens the song the way
`CreateFileA` does, and checks the bytes arrived. On the old code that test
fails; a fake would not have caught it.

## Six of fourteen

From Z:, "Numb" now played, and `in_midi` even opened its karaoke lyrics
window from the file's lyric events. "A Thousand Miles" killed the whole
guest:

```
WASM crash: Error: MIDI stream event unsupported: 128
```

`in_midi` plays through `midiStreamOut`, which takes a buffer of `MIDIEVENT`
records. Event type 128 is `MEVT_LONGMSG`, a SysEx message, and "A Thousand
Miles" opens with a GM System On (`F0 7E 7F 09 01 F7`). A quick parse of all
fourteen of Amp's songs found SysEx in eight of them: GM System On, Roland GS
resets, and Roland display text. So two thirds of the library crashed
Winamp.

The engine refused SysEx on purpose. `midiOutLongMsg` threw too, with a
comment saying the synthesizer had no SysEx receiver and must not report
completion for bytes it did not consume. That is a good rule, so the fix
gives the device a receiver rather than deleting the throw:

- A GM, GM2, GS or XG reset stops notes and puts programs and channel volumes
  back to their state at open.
- Any other exclusive message is read and discarded, which is what the MIDI
  specification asks of a receiver that does not implement it. A non-Roland
  synthesizer ignores Roland's parameter changes.

Either way the bytes are consumed, and `MOM_DONE` is true.

The stream parser needed more than relaxing a type check. It assumed every
event is 12 bytes. A long event's header is followed by the message bytes,
padded to a DWORD, so allowing type 128 alone would have parsed SysEx bytes
as events. The long event also has to stay in the queue: dropping it would
lose its delta time and shift every later note. The fork's test now plays a
note, a GS reset 50 ms later and another note 50 ms after that, and checks
that the reset silences the held note at its own time.

This went into the `codebutler/berrry-wine` fork as one commit to
`lib/host-audio.js`. pc re-vendored it, and the engine wasm came out
byte-identical, which is what you want when only a JS host library changed.

Then each of the fourteen songs went through a fresh Winamp: a one-song
playlist, Play, and a reading of the desktop's audio analyser, whose
baseline with nothing playing is flat zero. All fourteen kept the guest
alive and made sound. "Bring Me to Life" read silent on the first pass; its
first note is at 14.4 seconds, after a long count-in, and a 20-second wait
heard it.

![Winamp's playlist editor showing Amp's fourteen songs loaded from Z:, with titles and lengths](./assets/winamp-plays-amps-midi/amp-library-in-winamp.png)

![in_midi's karaoke window scrolling the lyrics of "A Thousand Miles" while it plays](./assets/winamp-plays-amps-midi/a-thousand-miles-lyrics.png)

## Detours in the harness

Driving a Win32 dialog from a test browser cost almost as much time as the
bugs did:

- `agent-browser keyboard type` inserts text into the focused DOM element,
  which was the Wine catalog's search box, not the guest's File name field.
- Raw CDP key events did nothing at first because a `chrome://newtab` tab
  was in front; CDP input only reaches the front tab.
- A keydown counter on `document` read zero, which looked like "keys never
  arrive". The desktop's keyboard broker listens on `window` in the capture
  phase and stops propagation, so a counter on `window` saw them all. The
  first counter was measuring the wrong place.

Once keys reached the page, Notepad's edit control took them, and its Save
landed in YoreFS byte for byte. The File name field of the common Open and
Save dialogs did not: the caret vanished and nothing appeared, in Winamp and
in Notepad alike. That is a real gap in the dialog's keyboard path, not the
harness, and it is still open.

So the songs were loaded through Winamp's own startup playlist,
`winamp.m3u`, pointing at `Z:\Home\Music\…`. CDP mouse clicks worked
throughout, so playlist double-clicks and the transport buttons were real
input.

## What's still different

Winamp's songs do not sound like Amp's. The engine looks for a
`WebAudioTinySynth` global, pc's worker does not load one, and the engine
falls back to its oscillator synthesizer. The notes and timing are right; the
instruments are square waves. Amp uses a soundfont. Loading TinySynth in the
worker is the obvious next step.

Opening a song from Winamp's Open dialog does not work yet either. Its
list shows no Z: entry, and its File name field takes no keys (above). Today
the playlist is the way in. Both are still open.

## Lessons

- **When pc wraps a vendored method, re-check the call graph on every
  re-vendor.** The Wine rules say this about `_repaintOnce`, and it happened
  again here with `createFile`. A wrapper on a method nobody calls fails
  silently.
- **Test a wrapper against the real thing when it loads headless.** The fake
  VirtualFS encoded what its author knew at the time; the real one encoded
  what the engine does now.
- **Know when the music starts before calling silence a failure.** A
  file whose first note is 14 seconds in reads exactly like a broken synth
  over a 10-second window.
- **Count the corpus before sizing the fix.** One song that played and one
  that crashed was not a picture. Parsing all fourteen showed most of the
  library had SysEx, which made the engine fix the job instead of a footnote.
- **A deliberate refusal deserves a real implementation, not a removed
  throw.** The fork's comment was right that a synthesizer must not pretend
  to consume bytes. The answer was to consume them.
