---
title: "Resurrecting MacinTalk: the real 1994 Mac voices in a web desktop"
date: 2026-07-08T12:54:43Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01FgeWCDMA5f7dDxiCJHVBkj
pr: https://github.com/codebutler/yore/pull/417
tags: [reverse-engineering, emulation, 68k, wasm, tts, butler]
summary: >
  Bringing Apple's original MacinTalk 3 synthesizer (Zarvox, Trinoids, Cellos,
  …) into Butler by emulating the 1994 68k binary under a from-scratch Musashi
  harness — resource forks, an async real-time synthesis loop, heap-dump
  disassembly, two self-inflicted bugs, and a bit-exact wasm build.
---


*A reverse-engineering story: no source code, no emulator, no documentation — just a 30-year-old binary, a CPU core, and a lot of disassembly.*

---

If you used a Macintosh in the nineties, you remember the voices. Not just Fred, the sensible default — the *weird* ones. Zarvox, the deadpan alien ("That looks like a peaceful planet."). Trinoids, the robot collective ("We cannot communicate with these carbon units."). Cellos, which doesn't speak so much as *sing* everything to a bowed-string drone. Good News, which delivers any text as a ta-da jingle; Bad News, which delivers it as a funeral dirge.

Those voices shipped with Apple's PlainTalk in 1994, in a synthesizer called **MacinTalk 3**, built for Apple by SoftVoice. And then they effectively vanished. The engine was 68k Mac code, wired into the classic Mac OS at the hip. There's no source. There's no modern port. macOS still carries descendants of a few voices, but the originals — the exact grain of that formant synth pushing 8-bit samples at 22254 Hz — exist only inside the old binaries.

I have a web-based desktop project with a chat assistant named Butler, who speaks his replies through pluggable retro TTS engines — SAM, eSpeak, DECtalk. The obvious question wouldn't leave me alone: **could Butler speak with the *real* Zarvox?** Not an impression of it. The actual synthesizer.

This is the story of getting there. It took a from-scratch 68k emulation harness, a week of disassembly, several wrong theories, one glorious bug in my own code, and — in the end — an audio file that is bit-for-bit what a Macintosh Quadra would have produced.

## The options, and the one that was obviously right

There were two ways to do this.

**Path B** was resynthesis: reverse-engineer the *voice data* (each voice is a small file of formant parameters), then feed it into a modern Klatt synthesizer. This produces something that sounds *like* the voices. But every deviation between the modern synth and SoftVoice's — different resonator topology, different noise source, different interpolation — moves you away from the sound you remember. You end up with a cover band.

**Path A** was emulation: run the original engine binary on an emulated 68k CPU, fake out the Mac operating system around it, and capture the audio it generates. Bit-exact by construction. There was even precedent — the AmigaNarrator project does exactly this for the Amiga's speech engine, which was written by (small world) the same SoftVoice founders.

Path A it was. The catch: MacinTalk 3 isn't a self-contained program. It's a **Component Manager component** that lives inside classic Mac OS and calls the Toolbox constantly — Memory Manager, Resource Manager, Sound Manager, Time Manager. There's no existing shim for "run a Mac speech component headless." I'd have to build the operating system illusion myself.

## Getting the bits

First problem: the files. Classic Mac software lives in **resource forks** — a parallel data stream that evaporates if you copy files carelessly. The engine and voices had to arrive with forks intact, which meant AppleDouble encoding and a trip through The Unarchiver for the Compact Pro archives (a format that peaked around 1993).

Out of the archives came treasure: the MacinTalk 2 and MacinTalk 3 engines, all 27 voice files, and later the PlainTalk 1.2 **Speech Manager** itself. Cracking them open with a little resource-fork parser showed the engine's anatomy: a `thng` component descriptor, and a series of `ttvi` resources — the largest ones curiously named **Gershwin, Rachmaninoff, Tchaikovsky, Wagner, Verdi, Beethoven, Prokofieff, Bach, Mozart**. (Hold that thought.)

Each voice file was tiny — a 714-byte `ttvd` "voice description." Zarvox's contained its name, its parameters, and its immortal demo phrase, right there in a Pascal string: `"That looks like a peaceful planet."`

## Building a fake Macintosh

The harness is one C file. It embeds **Musashi**, a battle-tested 68k CPU core from the MAME world, gives it 16MB of RAM, and loads the engine's code resource at a fixed address.

The clever part — the part that makes the whole thing tractable — is how classic Mac OS system calls work. Toolbox calls are **A-line traps**: opcodes starting with `0xA` that the CPU can't execute, so it raises a line-1010 exception and the OS handles it. My harness points the exception vector at a sentinel address; when the CPU lands there, C code reads the trap word, emulates that one Toolbox call, and resumes the 68k.

So the game becomes: run the engine, see which trap it dies on, implement that trap, repeat. `NewHandle`. `GetResource` (served from my parsed resource files). `Gestalt` (lie and say we're a 68040). `SndNewChannel`. `SysEnvirons`...

...which produced the first great humbling. The engine's `Open` call kept corrupting its own stack frame in a way that looked exactly like an engine bug. Days of tracing later: `SysEnvirons` fills in a 16-byte record, and my implementation wrote **18** bytes, quietly stomping a saved register that the engine restored much later. The original engine was flawless. The 1994 code was not the problem. The 2026 code was the problem. This would become a theme.

With enough traps implemented, the milestones fell: `Version` returned the right number. `Open` ran 700,000 instructions of initialization and built its synthesis tables. `UseVoice` loaded the real Zarvox parameters. And `SpeakText`... returned immediately, having apparently done nothing.

## The wall: an engine with nobody home

Here's where it got genuinely hard, in a way I didn't expect.

MacinTalk 3 is **completely asynchronous**. `SpeakText` just stashes a pointer to your text and returns. Everything — tokenizing words, converting letters to phonemes, computing formant frames, generating samples — happens later, inside a real-time machine clocked by the **Sound Manager**: the engine queues an audio buffer, the hardware plays it, a completion callback fires at interrupt time, a deferred task runs the next slice of synthesis, which queues the next buffer. The engine is a co-routine with the sound chip.

My harness had no sound chip. Nothing ever "finished playing," so nothing ever advanced. The engine sat parked on a leading-silence frame forever, emitting empty buffers.

I attacked this from every wrong angle available. I found the formant synthesizer's inner core by static analysis and *forced* its gate flags — it dutifully synthesized 8KB of silence, because no phonemes had been prepared. I hand-called internal functions up the chain, and each one revealed another empty upstream buffer. The word records: zeros. The phoneme queue: zeros. It was like breaking into a factory and turning on machines one by one — every conveyor belt was empty, because the *plant* wasn't running.

The lesson crystallized slowly: **you cannot poke this engine into working. You have to drive it the way the Mac drove it.**

## Reading the engine's mind

To do that, I needed to actually understand the real-time loop, which meant serious disassembly. One technique cracked it open: the component on disk is just a 9KB loader stub — the real engine copies itself into heap memory at runtime. So I made the harness **dump its emulated heap to a file right after `SpeakText`**, and ran capstone's M68K disassembler over the dump.

68k code addresses its state as offsets off a base register — `$5c3c(a4)` — and those 16-bit displacements are grep-able in raw bytes. So I could ask questions like *"show me every instruction that touches offset `$5c3c`"* and get the complete cast of characters around any state variable. Slowly the whole machine emerged:

- a **phase machine** (offset `$5c36`) sequencing each phoneme: load formant targets → interpolate sub-frames → generate samples;
- a letter-to-sound converter and tokenizer, called lazily, mid-playback;
- a **gate** (`$5c3c`/`$5e4e`) that arms the synthesizer core for exactly one chunk;
- the Sound Manager callback that decrements buffers-in-flight and schedules a **Deferred Task** — the interrupt-time bottom half — that runs the next synthesis slice;
- and three banks of formant parameters (staging → target → active) shuffled between them like a bucket brigade.

Every seam mapped. And still: silence. Two specific discoveries stood between me and audio, and they were both delicious.

## Breakthrough one: I was overwriting the text while it was being read

The component's selector 7 — which I'd assumed was "speak" — takes a text pointer *and* a handle. I'd been passing the same buffer for both. Disassembling the dispatcher revealed the truth: selector 7 is **TextToPhonemes**, and the handle is a *separate output buffer* for the phoneme string. My harness had the engine reading text out of a buffer it was simultaneously writing phonemes into — eating its own input mid-sentence.

Passing a proper scratch buffer, the engine wrote back 18 bytes:

```
_hEHl1OW _w1AXrld.%
```

"Hello world," in MacinTalk phoneme code, produced by the real 1994 letter-to-sound rules. The pipeline had been *working the entire time*. Every "broken" stage I'd chased for days was my own test harness feeding it garbage. (Theme.)

## Breakthrough two: the real speak call

If selector 7 was TextToPhonemes, what actually *speaks*? Decoding the selector jump table properly: **selector 1 is `SpeakBuffer(text, len, controlFlags)`** — it even honors the documented Speech Manager flag constants. It resets the engine's flag state machine, queues the text, opens the synthesis gate, and emits the first buffer, all in one call.

Combined with the faithful driver I'd built from the disassembly — a proper FIFO of sound commands, where "a buffer finished playing" fires the real completion callback, which schedules the real deferred task, which runs the real synthesis slice — the engine simply... came alive. Phase machine cycling. Formant targets changing. Buffers arriving full of waveform.

Thirty-two pump rounds later it set its own done-flag and stopped, leaving 33,712 samples in my capture buffer: **1.5 seconds of Zarvox saying "Hello world."** Generated by the original code, on an emulated CPU, through the original tables, with no state forced anywhere.

I have listened to a lot of audio files. Few have felt like that one.

![Waveforms of Zarvox, Cellos, and Trinoids each saying "That looks like a peaceful planet." — three visibly distinct envelopes at 8-bit / 22254 Hz](./assets/2026-07-08-resurrecting-macintalk/waveforms.png)

Hear them for yourself — the actual bytes, straight from the emulated engine:
[Zarvox](./assets/2026-07-08-resurrecting-macintalk/audio/zarvox.wav) ·
[Cellos](./assets/2026-07-08-resurrecting-macintalk/audio/cellos.wav) ·
[Trinoids](./assets/2026-07-08-resurrecting-macintalk/audio/trinoids.wav)

<audio controls src="./assets/2026-07-08-resurrecting-macintalk/audio/zarvox.wav"></audio>
<audio controls src="./assets/2026-07-08-resurrecting-macintalk/audio/cellos.wav"></audio>
<audio controls src="./assets/2026-07-08-resurrecting-macintalk/audio/trinoids.wav"></audio>

## Nineteen voices, and the case of the missing cellos

Rendering all the voices surfaced one last mystery: Cellos didn't sing. It came out sounding like Fred. So did the other "effect" voices.

The disassembly of the voice loader had the answer: effect voices carry their instrument as an extra resource — a `ttvw` **wavetable** in the voice's own file. Cellos has an 11.8KB one literally named `BowedStr`. Pipe Organ has `PipeOrgan`; Deranged has `Insane`; Hysterical has `Male Laugh`; Albert, wonderfully, has `Crow`. My resource manager wasn't serving the `ttvw` type, so `UseVoice` had been failing with `resNotFound` and silently falling back to default parameters. One more trap handler, and Cellos sang. (And those musician-named resources in the engine? Sibling tables for the effect-voice machinery. Somebody at SoftVoice had a naming scheme and committed to it.)

One pair kept bothering me: Junior (the kid) and Kathy (the adult woman) rendered almost identically — same pitch, near-identical spectrum. I audited the entire parameter path: the pitch offsets applied, the duration scalars applied, even the engine's **male/female glottal-source table selection** worked (I verified by force-flipping Kathy's gender flag and watching the output change). Everything checked out, and yet they sounded the same. Before tearing deeper, sanity demanded a control group — so we fired up a *real* Macintosh.

Junior and Kathy sound nearly the same on real hardware too.

The emulation was faithful. It was faithful *to a quirk*. That's the moment I fully trusted the harness: it reproduces not just the voices but their imperfections.

## From harness to product

The rest was engineering, and it went almost suspiciously smoothly — the payoff of the emulate-don't-port decision:

- **A tiny C API** on the harness: `mt_boot()`, `mt_use_voice()`, `mt_speak()`, `mt_pcm()`.
- **Compiled to WebAssembly** with emscripten: Musashi + harness came out to a 623KB wasm that boots in 110ms and synthesizes about 3× faster than realtime. The browser build's PCM is **byte-identical** to the native build's.
- **Wired into Butler** as a voice engine: 19 new entries in the picker, lazy-loading ~1.3MB of wasm and resources on first selection.

![Butler's Settings voice picker, now listing all 19 MacinTalk voices — Fred, Kathy, Junior, Ralph, Princess, Zarvox, Trinoids, Whisper, and more — alongside the existing SAM / eSpeak / DECtalk engines](./assets/2026-07-08-resurrecting-macintalk/voice-picker.png)
- And one field bug worth admitting: the first integration ran synthesis on the main thread, and long replies visibly froze the desktop while the 68k churned. The emulator now lives in a Web Worker — a 9-second utterance renders with a worst-case main-thread hiccup of 20ms — and the project grew a new standing rule: *expensive compute never runs on the main thread, and `await` doesn't save you if the work is synchronous.*

## What I'd tell you if you're about to do something like this

**Emulate the original when the original is the point.** Every reimplementation argument ends with "close enough," and for artifacts like these voices, close enough isn't. The emulation route front-loads the pain (build a fake OS) but the fidelity is free forever after.

**When a 30-year-old shipping binary looks buggy, it's you.** Every single "engine bug" in this project — the corrupted stack frame, the empty word records, the self-destructing text buffer, the mute cellos — was my harness lying to the engine. Code that shipped to millions of Macs earned the benefit of the doubt.

**Async systems can't be poked into life.** I lost days calling internal functions with hand-built state. The engine only ever worked when I reproduced its *environment* — the buffer-completion heartbeat it was designed to dance with. If a system was built around an event loop, you owe it an event loop.

**Dump memory and grep the disassembly.** The runtime-heap-dump + displacement-grep technique turned an opaque 100KB binary into a map in a couple of days. Static analysis of the on-disk file would have missed everything (it's a loader stub); pure dynamic tracing would have drowned me. The hybrid — run it real, then read it dead — was the whole ballgame.

And now, when Butler answers a question, he can do it as an alien surveying our world. *That looks like a peaceful planet.* It does, Zarvox. It does.

---

*The emulation harness, the full reverse-engineering record (every offset, every selector, every dead end), and the disassembly tooling are in the project's research tree. The Apple/SoftVoice binaries themselves are 1994 abandonware and travel with the app, not the write-up.*
