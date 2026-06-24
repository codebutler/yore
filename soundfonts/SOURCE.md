# Bundled soundfonts — provenance

The FluidSynth MIDI backend (`js/midi-fluidsynth.js`, used by Amp + Tetris)
loads one of these as its instrument bank.

- `GeneralUser-GS.sf3` — GeneralUser GS by S. Christian Collins
  (https://schristiancollins.com/generaluser.php), a General MIDI bank.
- `Meowsic-Cat.sf3` — a novelty "cat keyboard" (Meowsic) bank; powers Amp's
  Cat-vocals / Meowsic mode.

## SF3 (Ogg/Vorbis) format

Both ship as **SF3** — the same SoundFont structure as SF2, but each sample's
raw 16-bit PCM is stored as an independently Ogg/Vorbis-compressed stream. This
is ~4-7x smaller on disk than `.sf2` (GeneralUser 32.3 → 8.4 MB, Meowsic
19.9 → 3.0 MB; issue #292) and PCM doesn't compress on the wire, so it's a real
saving. FluidSynth reads SF3 transparently — but only the **`-with-libsndfile`**
libfluidsynth build (see `vendor/js-synthesizer/SOURCE.md`); the plain build
loads SF3 instruments as silence.

## Regenerating from the original .sf2

The SF3 files were produced from the upstream `.sf2` with:

```sh
python3 scripts/sf2-to-sf3.py GeneralUser-GS.sf2 GeneralUser-GS.sf3
python3 scripts/sf2-to-sf3.py Meowsic-Cat.sf2    Meowsic-Cat.sf3
```

(VBR quality 0.5; needs `pip install soundfile numpy` over a system libsndfile
with Vorbis — `apt-get install libsndfile1`.) The converter is deterministic for
a fixed libsndfile/libvorbis. See the script header for the exact SF3 layout it
emits and how FluidSynth reads it back.
