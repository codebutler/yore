---
title: "Amp keeps its synthesizers"
date: 2026-10-05T21:51:31Z
author: "Codex with Eric"
tags: [native, audio, bun, wasm]
summary: >
  Amp's existing MIDI synthesizers can run outside the browser. The missing
  piece was a Web Audio graph with Bun-owned worklets and a real output host.
---

Amp already knew how to play MIDI. It had FluidSynth, a sample-based Soundfont
backend, and a Hybrid mode that sends the likely vocal channel to a cat
soundfont. Writing a new native synthesizer would have duplicated the most
interesting part of the player while leaving the old one behind in the browser.

The missing piece was underneath those engines. Native Yore could send PCM to
SDL, but Amp's synths expected Web Audio nodes, a graph clock, message ports and
AudioWorklet processors. A device output function alone cannot satisfy those
expectations.

## Keep the graph, replace the host

The promising JavaScript Web Audio package was not suitable as a default import.
Its graph came with Node-oriented loading, decoding and device adapters. Running
those through Bun's Node compatibility layer would have missed the requirement.

Instead, the adopted artifact starts at the readable graph source of
`web-audio-api` 1.5.6. A dedicated Bun build selects the graph, substitutes explicit
host hooks for module loading and decoding, and rejects the Node device path.
The result is a self-contained JavaScript module with a manifest and collected
licenses. The build dependency lock still records the upstream package's declared
dependencies; they are not the runtime graph. Installation runs without scripts.

A small readable source patch lets the context own its MessageChannels and
worklet evaluation. The unchanged FluidSynth scripts then see the worklet global
and clock they expect. Browser Amp continues to use browser Web Audio. Native
Amp instantiates the same backend classes in a Bun worker and sends their output
to the existing Bun FFI/SDL host.

This is deliberately narrower than a complete Web Audio implementation. It is
an adopted graph for the paths these synths use, with tests for those paths.

## The awkward details are ownership details

A worker request cannot clone an arbitrary parser instance. The first native
integration hit a structured-clone failure on the parsed MIDI model. The boundary
now sends the fields the backend actually needs: track instruments, notes,
channels and duration, alongside the original MIDI bytes.

Playback also has two positions: how far the graph has rendered, and how far the
output device has consumed. Reporting only graph time makes the playhead lead the
sound. The native facade subtracts queued frames from its snapshots. Pause closes
its own output stream immediately and invalidates the outstanding render receipt,
so a late worker reply cannot restart playback.

Cleanup exposed another old assumption. Hybrid initializes two synths in parallel.
A rejected `Promise.all` could lose the successful half. The shared initialization
now waits for both outcomes, retains their identities and retires any successful
owner if its partner failed. Both browser and native benefit from that fix.

Closing the app must reach the worker before waiting for pending asset loads.
Otherwise an awaited shutdown can wait on the very download its close message
was supposed to cancel. The close path aborts those owned reads, awaits task
retirement, closes its exact worklet channels and then terminates the worker.
There is no process-exit shortcut.

## A song is wider than a GPU texture

The first longer-song desktop workflow found a problem outside the audio graph.
The sequencer represented an entire song as one Canvas. During native window
presentation that could request a 22,222-pixel-wide Metal surface and abort.

The shared fix keeps the song's full scroll extent but paints only the visible
horizontal slice. The labels stay ordinary widgets; note positions and the
playhead still use the same pixels-per-second scale. Browser comparison caught
a second detail: reopening the panel while paused needed a size-triggered repaint.
A playing-only check would have missed the blank paused panel.

## What the evidence says

Here is an original single C4 note rendered through the adopted graph and the
existing FluidSynth WASM. It is a direct PCM capture, not a recording from the
Mac's speakers.

[Original MIDI note](./assets/amp-keeps-its-synths/original-note.wav)

<audio controls src="./assets/amp-keeps-its-synths/original-note.wav"></audio>

The regression tests render this note through FluidSynth, Hybrid and Soundfont,
check finite nonzero samples, verify the explicit cat-channel override and check
that paused position stays fixed. The Soundfont check needs the existing online
sample bank and native sample decoder, so it is opt-in.

A separate real desktop test opens bundled songs, drives SDL-queued transport
controls, switches Cat Mode, quits and reopens Amp, then checks natural exit with
zero tracked native resources. The output is muted during that test. It proves
routing and ownership, not listening quality or physical keyboard acceptance.
Native Viz still has no analyser feed and remains blank. Arbitrary worklet
compatibility and hardware MIDI devices are also outside this change.

The useful abstraction survived. The browser still supplies its graph; Bun
supplies another host for the same musical policy. Keeping those responsibilities
separate let Amp keep the part that already knew how to turn a song into cats.
