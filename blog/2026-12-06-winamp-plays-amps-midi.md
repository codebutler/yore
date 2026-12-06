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

pc's live drive (`apps/berrrywine/live-fs.ts`) wraps the vendored `VirtualFS`. When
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
in Notepad alike. That was a real gap, not the harness (the follow-up
below found where).

So the songs were loaded through Winamp's own startup playlist,
`winamp.m3u`, pointing at `Z:\Home\Music\…`. CDP mouse clicks worked
throughout, so playlist double-clicks and the transport buttons were real
input.

## The follow-up: closing the gaps

The first PR shipped with three gaps written down. A second pass closed two
of them.

**Z: was invisible to Win32.** The dialog lists drives from
`GetLogicalDrives`, which reports C:, D: and whatever is in the VirtualFS's
`driveTypes` map. The live drive only put `z:` in the directory set, so no
program could see it. Registering it as a fixed drive (as Wine's own Z: is)
put `[-z-]` in the list.

**Keys had nowhere to go.** The dialog's "dead" File name field turned out
to be two problems. The first was pc's: a guest dialog is a Yore window of
its own, and opening one left DOM focus on the page body, so the keys
reached no canvas at all. Clicking into the dialog fixed it, which is why it
looked like a dialog bug. The worker now tells the shell which top-level
owns the guest's keyboard (the window holding focus, else the frontmost),
and the shell focuses that window's canvas while the program is active.
Z-order alone was the wrong signal: Winamp's Open dialog sits below
Winamp's own windows. Notepad's Save As now takes typing with no click, and
the keyboard comes back to Notepad when it closes.

The second problem was the engine's. Winamp's Open dialog got the keys (the
trace showed them arriving at its canvas), but its File name field never
showed them, while Notepad's identical dialog did. The obvious guess was
thread routing: Winamp has several threads, and the engine's keyboard owner
is per process. A `[wine-keys]` trace (now in-tree behind
`yore.berrrywine.keyDebug`) showed focus, owner and edit target all
correct, and a named-function build of the engine showed the dialog's own
modal pump taking every key. So it wasn't routing.

Logging inside that pump settled it: WM_KEYDOWN and WM_KEYUP reached the
edit, and WM_CHAR never did. `$input_route_to_owner` throws away WM_CHAR for
a thread that has never called TranslateMessage, which is Win98's rule:
WM_CHAR only exists because TranslateMessage posts it. Notepad translates;
Winamp never does. Dialog controls are exempt, because IsDialogMessage
translates for them, but the exemption looked for a dialog record, and
only dialogs the guest creates have one. The open/save dialog is built
natively by the engine, so it had none. On real Windows GetOpenFileName
runs USER's own modal loop, which translates whatever the program does.
The fix in the fork (`$in_system_modal`) recognises that case: the
window's top level is the running modal dialog, and that dialog's
procedure is the native one. A guest's own dialogs and every other window
keep the Win98 rule.

![Winamp's Open dialog with a path typed into File name](./assets/winamp-plays-amps-midi/open-dialog-typed.png)

Typing a path and pressing Enter now opens and plays the song.

One leak was left: the Enter that closed Notepad's Save As also typed a
line break into Notepad. It is the same split seen from the other side. On
Windows the dialog's loop takes Enter with IsDialogMessage, TranslateMessage
never runs on it, and no WM_CHAR exists. Here the host had already queued
the character behind the key, and once the dialog was gone Notepad's own
loop picked it up. Now IsDialogMessage and the native modal pump mark a
key they consume, and the hardware input poll drops that key's character.
Tab and Esc have no host character, so the next key down clears the mark
instead of eating an innocent letter. The
dialog also reaches the songs by mouse: double-click `[-z-]`, then
`home`, `music`, and a song.

![Winamp's Open dialog listing Amp's songs under Z:\home\music](./assets/winamp-plays-amps-midi/open-dialog-z-music.png)

**Square waves.** The engine plays MIDI through a `WebAudioTinySynth`
global when one exists, and pc never vendored it. Loading it was one line;
running it was not. pc's worker has no AudioContext, only a proxy that
serializes a narrow slice of Web Audio to the main thread, and TinySynth
needs more of it:

- convolvers, compressors and periodic waves,
- `detune` and `setTargetAtTime`,
- connecting an LFO into an oscillator's `detune` AudioParam rather than
  into a node.

Two lifetime rules broke too. The main side dropped a node when it was
disconnected, but the engine disconnects TinySynth's compressor and
connects it again. It also dropped a buffer when the source playing it
ended, but TinySynth plays one noise buffer for every drum hit. Now the
worker decides when an object is gone: each proxy is registered with a
`FinalizationRegistry`, and when the guest drops one the main side drops its
copy. (Bun's test runner never runs those callbacks, which made the first
version of the test pass vacuously; the registry is injectable now, and the
test collects by hand.)

TinySynth also declares a custom element when `customElements` exists, and
pc's worker shim stubs `customElements` so engine code can call `define()`.
So the synth's script failed to load with `HTMLElement is not defined`, and
Winamp refused to start. The shim now supplies a base for the declaration.

During playback the page now creates one convolver, one periodic wave and
hundreds of oscillators: TinySynth's graph, not the fallback's. Winamp's MP3
path, which shares the bridge, still plays.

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
- **Before blaming a control that ignores keys, ask where DOM focus is.**
  The File name field looked broken in the engine; for Notepad it was a
  focus that never left the page body.
- **Trace each message kind, not "the keys".** "Keys arrive" was true for
  WM_KEYDOWN and false for WM_CHAR, and the bug lived entirely in that
  difference.
- **Count the corpus before sizing the fix.** One song that played and one
  that crashed was not a picture. Parsing all fourteen showed most of the
  library had SysEx, which made the engine fix the job instead of a footnote.
- **A deliberate refusal deserves a real implementation, not a removed
  throw.** The fork's comment was right that a synthesizer must not pretend
  to consume bytes. The answer was to consume them.
