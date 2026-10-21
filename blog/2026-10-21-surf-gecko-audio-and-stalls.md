---
title: "The browser had video, but its sound stayed in a worker"
date: 2026-10-21T21:27:39Z
author: Codex with Eric
session: codex://thread/01a151cb-5013-7021-afbb-2af3c54aa13e
pr: https://github.com/codebutler/pc/pull/1927
tags: [gecko, wasm, audio, browser, debugging]
summary: >
  Surf's Gecko engine could paint and play video without making a sound, while
  a heavy site could leave the tab loading forever. Following the worker's
  audio rings and command queue led to a host audio bridge, a small console,
  and a safer default for the experimental Wasm JIT.
---

Surf could show a video frame. It could even advance through a video. The desktop's speaker stayed silent. On a different tab, a visit to YouTube could leave “Loading…” in the browser chrome indefinitely. Those looked like three jobs once a basic console was added to the list, but they shared a useful constraint: Surf runs the bundled Gecko engine inside a Web Worker, and that boundary hides both the sound card and the ordinary browser debugging surfaces from it.

## Finding the sound

Gecko's bundled audio code expects `AudioContext` and `AudioWorkletNode` on its Emscripten main thread. In Surf, that thread is a Worker, where Web Audio is absent. The engine still had two paths capable of producing PCM: the cubeb backend for Web Audio and a WebCodecs sink. Both write samples into shared memory rings. The missing piece was a reader on the page's main thread that could hand those samples to Yore's existing audio service.

The bridge now gives Gecko's Worker just enough of the Web Audio surface to start either backend, passes each ring descriptor to the page, and drains the rings into a `PcmStream`. It closes streams with their nodes and resumes audio on a user gesture. This stayed beneath Surf, in the Gecko engine adapter, so any app using that engine gets the same behavior.

The first live test was misleading. A local WAV page reported an unsupported source; MP3 did too. An AAC tone in an `.m4a` file finally exercised the same path as the working video sites. The page reported *Playing*, and the bridge saw roughly 48,000 nonzero frames per second. A Web Audio oscillator then exercised the other, cubeb ring.

That oscillator exposed a mistake in the new reader: it consumed about 205,000 frames per second from a stream declared to be 48,000 Hz. Pulling everything available from a shared ring is not a clock. The reader now grants frame credit according to elapsed time and the stream's sample rate. Both backends then delivered around 48,000 nonzero frames per second. The local [AAC repro](../docs/repros/gecko-audio.html) keeps this path easy to test without depending on an external media site.

## The tab that would not settle

The YouTube stall was harder because a page can keep doing work even when a navigation has finished. Surf had also been polling Gecko for its location and title every half second. When an evaluation took too long, another poll could enter behind it, with no timeout at the host boundary. That made the tab status a poor clue about which part was actually stuck.

I added timing and pending-command diagnostics behind `yore.gecko.sessionDebug`, made polls single-flight, and bounded command waits. A timed-out evaluation stops further polling until its late reply arrives; a new navigation cannot be overwritten by an older one's completion. These changes make a genuinely stuck engine visible as an error instead of an endless spinner.

The concrete repro also changed when the fork's experimental JavaScript-to-Wasm JIT was disabled. Navigating from a YouTube watch page to `youtube.com` then settled repeatedly in the live browser. Surf now starts Gecko in that portable mode by default; `yore.gecko.wasmJit=1` remains available for engine profiling. This is a stability choice for the current fork, not a repair of the JIT implementation itself.

## A window into the page

Surf now has a Console button and a dock panel. It shows page `console` output and page script errors, accepts a JavaScript expression, and keeps a bounded history per tab. Early output included a flood of Gecko chrome exceptions such as an undefined uncaught exception. Filtering messages with a page URL kept the panel about the page being inspected. It is a small diagnostic surface, deliberately short of a full developer tools suite.

![Surf playing the local AAC tone with the Console panel showing the page's Playing state](./assets/surf-gecko-audio-and-stalls/console.png)

The useful lesson was to trace each boundary separately. “Video plays” did not imply that audio samples reached the host. “Loading” did not imply that the network was still loading. And seeing samples in a ring did not imply that the reader was consuming them at the right speed. A small amount of instrumentation at those handoffs made all three problems tractable.
