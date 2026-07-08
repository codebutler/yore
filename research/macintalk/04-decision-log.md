# Decision log & full narrative

Every idea considered in the originating conversation, what was decided, and
why — so the next agent doesn't relitigate settled questions or repeat
rejected experiments.

## Origin

Started from this gist of the macOS `say` **en_US** voices and their classic
demo phrases: https://gist.github.com/mculp/4b95752e25c456d425c6
The idea began as a Butler easter egg ("type a voice name, hear its phrase")
and escalated to: pull the **real** original voices into Butler.

### The en_US voice list (reference)
The 24 classic macOS en_US voices + demo phrases (from the gist):
```
Agnes       Isn't it nice to have a computer that will talk to you?
Albert      I have a frog in my throat. No, I mean a real frog!
Alex        Most people recognize me by my voice.
Bad News    The light you see at the end of the tunnel is the headlamp of a fast approaching train.
Bahh        Do not pull the wool over my eyes.
Bells       Time flies when you are having fun.
Boing       Spring has sprung, fall has fell, winter's here and it's colder than usual.
Bruce       I sure like being inside this fancy computer
Bubbles     Pull the plug! I'm drowning!
Cellos      Doo da doo da dum dee dee doodly doo dum dum dum doo da doo da doo da doo...
Deranged    I need to go on a really long vacation.
Good News   Congratulations you just won the sweepstakes and you don't have to pay income tax again.
Hysterical  Please stop tickling me!
Junior      My favorite food is pizza.
Kathy       Isn't it nice to have a computer that will talk to you?
Pipe Organ  We must rejoice in this morbid voice.
Princess    When I grow up I'm going to be a scientist.
Ralph       The sum of the squares of the legs of a right triangle is equal to the square of the hypotenuse.
Samantha    Hello, my name is Samantha. I am an American-English voice.
Trinoids    We cannot communicate with these carbon units.
Vicki       Isn't it nice to have a computer that will talk to you?
Victoria    Isn't it nice to have a computer that will talk to you?
Whisper     Pssssst, hey you, Yeah you, Who do ya think I'm talking to, the mouse?
Zarvox      That looks like a peaceful planet.
```
Note: modern macOS swapped some names/phrases in Ventura. The classic
**MacinTalk 3 novelty** voices (formant synth) are the targets: Zarvox,
Trinoids, Cellos, Bad News, Pipe Organ, Whisper, Boing, Bells, Bubbles, etc.
The cleaner ones (Alex, Victoria, diphone voices) are a different,
concatenative engine and are NOT the target.

## Key technical facts established (don't re-derive)

- **Two engine generations.** (1) Original **MacinTalk 1.0** (1984) ≈ Mark
  Barton's **SAM** — already in Butler as `voices/sam.js`. (2) **MacinTalk 3 /
  Pro** novelty voices by **SoftVoice, Inc.** — a formant synthesizer; the
  real target; NOT reverse-engineered publicly.
- **It's formant synthesis**, confirmed from multiple sources (SoftVoice /
  Amiga narrator lineage: "translator → phonetic codes; narrator → formant
  model"). So a Klatt-class synth is the right *substrate* for any resynth, and
  the audio is small/simple to capture from the real engine.
- **The engine is alive & proprietary, not lost.** SoftVoice still "sells" it
  (text2speech.com — looks abandoned, Eric says ignore it); it survives as
  Win32 DLLs (`TIBASE32.DLL`); officially licensed into **Plogue chipspeech**
  as "CiderTalk'84" (built by Hubert Lamontagne). So no one clean-roomed it —
  no incentive. There is **no open reimplementation and no documented voice
  format**.
- **The decisive precedent:** `nicodex/AmigaNarrator` runs the original Amiga
  `narrator.device`/`translator.library` 68k binaries under **Musashi**
  (68k CPU emu in C), trapping `exec.library` calls; outputs PCM. narrator =
  same SoftVoice engine family as MacinTalk. Musashi → wasm is routine.

## Options considered → verdicts

| Option | Verdict | Why |
|---|---|---|
| Recorded `say -v` samples (easter egg) | **Rejected** | Fixed phrases only; Butler speaks arbitrary text. Most legally defensible though. |
| eSpeak imitation presets ("homage") | **Built, verified, DELETED** | Eric wants the real voices. Commits 5b916de (add) → fcfb505 (revert). Do not re-add. |
| Klatt clean-room resynthesis (Path B) | **Fallback only** | Months of DSP + English front-end RE; yields an *approximation*, not the real voice. klatt-syn spikes belong here. |
| Wrap proprietary SoftVoice Win32 DLL | **Rejected** | Can't run a Win32 DLL in a vanilla-ESM browser SPA; only via heavy x86 emulation. |
| **Emulate original 68k binary (Path A)** | **CHOSEN** | Bit-exact real voices, no DSP RE, AmigaNarrator precedent, Musashi→wasm. |

## Why "the real voices" ⇒ Path A specifically

Eric: "delete all that and use the real voices." Only Path A produces the
genuine voices. Path B is our imitation; samples are fixed; DLL-wrapping is
infeasible in-browser. Path A = run their actual code, feed it the actual voice
data, capture the actual output.

## The homage detour (so it's not repeated)

Five eSpeak-driven presets (Zarvox/Trinoids/Bruce/Junior/Deranged) were added
to `voices/index.js`, verified in-browser (all rendered distinct PCM, picker
showed them, zero console errors), screenshotted, committed (5b916de), then
**reverted (fcfb505)** when Eric chose the real-voices path. The `(homage)`
label itself prompted "why does it say homage" — it was a transparency tag for
"this is an imitation." Moot now; the presets are gone.

## meSpeak phoneme dead-end (don't re-investigate)

Idea: tap Butler's existing eSpeak (meSpeak) for phonemes to drive klatt-syn
(Path B front-end). Finding: meSpeak runs under node (raw mode) but its
`speak()` only returns audio; eSpeak's phoneme output (`option_phonemes`
exists in the core) is **not wired through** the wrapper. So this is not a
cheap front-end. If Path B is ever pursued, the front-end must come from the
RE'd MacinTalk rules or a separate phonemizer.

## State at handoff

- Path A locked. Harness not started (blocked on files).
- Research + spikes committed on `claude/relaxed-keller-11wgbv`.
- Homage presets reverted; Butler unchanged from baseline.
- Blocker: obtain real `MacinTalk 3` + `Zarvox` with forks intact
  (`03-acquisition-and-transfer.md`). Then run HANDOFF §4.
