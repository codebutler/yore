# Stickies

Sticky notes pinned to the desktop — quick reminders that stay in view.

## Using it

- Each note is a small window you type directly into. Notes save themselves as
  you go.
- Make a new note from the desktop **New** menu or by launching Stickies from
  the Start menu. New notes land in your Stickies folder and appear on the
  desktop.
- Notes can be colored and pinned so they stay put.
- Every note is a pad. Click into a note and its bottom-left corner curls;
  drag the corner to peel the top
  sheet back, and pull it past the middle (or off the note) to tear it off:
  the sheet you wrote on becomes a note of its own where you let go, and the
  pad is left with a fresh blank sheet. A note you named takes its name with
  it. Let go sooner and the corner springs back. The pad keeps the torn-off
  text as a version named "Before tearing off" in its Version History.

## Files

- Notes are stored as files in `Documents/Stickies`, so they survive reloads
  and show up in Filer like any other document.
- If another program changes a note while you type in it, Stickies asks whose
  text to keep. The other text stays in the note's Version History.

## Scripting

Stickies exposes verbs (`newNote`, `count`, `notes`) for creating notes and
reading them back — see the [Scripting Reference](help://scripting-ref).
