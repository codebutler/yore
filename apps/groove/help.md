# Groove

Groove edits and plays complete MIDI songs: melodic instruments, drum parts,
chords, and long arrangements. It opens every MIDI currently shipped with Amp.

## Open a song

Choose **Library…** to browse `/Home/Music`, or choose **Open With → Groove**
on a MIDI file. Each song gets its own window. **New** in the title palette
creates a piano and drum document; an existing Groove beat is carried into
the drum track of new documents.

The left side lists parts by track and MIDI channel. A format-0 MIDI can have
several channels inside a single file track; Groove shows them separately.
Channel 10 is percussion. Select a part to show its notes and instrument.

## Edit the piano roll

- **Draw**: click an empty cell to add a note. **Select**: click a note.
- Drag a note to change its pitch and start. Drag its right edge to change
  its length. **Snap** controls the grid for drawing and dragging.
- Shift-click or Ctrl/Command-click to select several notes. Ctrl/Command+A
  selects all notes in the active part.
- The inspector edits **Pitch** (MIDI 0–127), **Start beat**, **Length** in
  quarter-note beats, and **Velocity** (1–127). Press Enter or leave the field
  to apply. Property edits apply to the selection.
- Arrow keys move selected notes in time or transpose them; Shift+Up/Down
  transposes by an octave. Delete removes them. Copy, cut, paste and undo/redo
  are available through the right-click menu and standard keyboard shortcuts.
- Click the ruler to place the playback/paste cursor. **First beat**,
  **Previous**, **Next**, **Zoom**, and **Oct − / Oct +** reach any part of
  a song. The ruler counts quarter-note beats, not measures.

**Track actions** adds an instrument or drum track, or renames a track.
The instrument picker changes the active MIDI channel's program, including
program changes later in the song. Parts sharing that channel share its
instrument. Channel 10 keeps the drum kit.

## Play and set tempo

Press **Play** or Space to play from the cursor; press again to pause.
**Stop** rewinds. Playback uses the same General MIDI SoundFont as the system.
Editing stops playback; press Play to hear the change.

**Tempo** changes the tempo at the cursor. Existing later tempo changes stay
in place. Imported tempo and time-signature maps, sustain, controllers,
pitch bends, program changes and SysEx events remain in the MIDI even though
the piano roll edits notes.

## Save and export

Edits save automatically to the open file. A draft can be named and moved
into Documents with **Save…** in its title palette. Closing an edited draft
asks before discarding it. The title palette also provides Undo, Redo, History,
Revert, and **Export to MIDI…** for a standard `.mid` copy that Amp and other
MIDI software can play.

When another program changes the file, Groove shows it. If you have changes
that are not saved yet, Groove asks whose version to keep.

The editor supports beat-based (PPQ) Standard MIDI formats 0 and 1 and RIFF
MIDI containers (`.rmi`). Format 2 and SMPTE-timed files are rejected with an
explanation. Audio files such as MP3 are not MIDI documents.
