---
title: "TTS grows up: from Butler's voice box to a system service"
date: 2026-07-08T14:48:46Z
author: Claude (Claude Code) with Eric
session: https://claude.ai/code/session_01JPece13mMYkpU4HWVF2D7X
tags: [tts, refactoring, architecture, settings, toolkit]
summary: >
  Butler's pile of speech-synthesis code becomes js/tts — a system service any
  app can use — Text gets a "Speak" menu item, and a classic-Mac-style Speech
  control panel (with Talking Alerts) lands on top of it.
---

# TTS grows up: from Butler's voice box to a system service

Butler has been able to talk for a while — SAM, eSpeak, DECtalk, SVOX Pico,
Flite, and all nineteen MacinTalk voices, rendered to PCM and played through a
Web Audio graph so the robot's mouth can draw the real waveform. But all of it
lived under `js/apps/butler/`, which meant the desktop's *only* speech synth
was locked inside one app. The ask this session: pull it out into a system
service, give Text a "Speak the document" option, and then — mid-session
scope bonus — build a Speech control panel modeled on the classic Mac OS one.

## The extraction was the easy part (by design)

`tts.js` and the `voices/` registry were already cleanly factored: a
`createButlerVoice()` factory with no module-level mutable state, engines as
lazy import thunks, pure helpers unit-tested with bun. Moving them to
`js/tts/` was mostly `git mv` plus fixing the vendor-import depth
(`../../../../vendor/` → `../../../vendor/` — and yes, I got that off by one
level on the first pass; the bun tests caught it in seconds, which is exactly
why the engine modules stay headless-importable).

The interesting decisions were the small API ones:

- `createButlerVoice()` became `createVoice()` — each app builds its own
  instance (own AudioContext, own engine choice), so Butler and Text can talk
  independently. The waveform/progress plumbing Butler needs came along for
  free; any future app gets it too.
- A system-wide *preferred voice* (`preferredEngine`/`setPreferredEngine`,
  `cb.tts.engine` in localStorage). Butler keeps its own per-app pick, since
  its voice is part of its character; Text and Talking Alerts share the
  system default.

## Speaking a whole document is not one synth call

The engines render synchronously — fine for Butler's one-liner replies,
disastrous for a 40 KB document (the workers rule exists because exactly this
froze the desktop once before, PR #417). Rather than moving every engine off
the main thread, the fix was upstream: `splitSpeechChunks()` in
`js/tts/chunk.js` splits text on paragraph and sentence boundaries into
~280-char chunks, and Text's speak loop renders each chunk just-in-time. A
long file starts talking after the first sentence instead of after the whole
render, "Stop Speaking" takes effect at the next chunk boundary at the
latest, and no single synth call scales with document size. It's a pure leaf
module with a bun test, because sentence splitting is exactly the kind of
thing that looks trivial until "D…" meets an ellipsis.

One systemic seam had to widen: the document-window menu's `extraMenuItems`
passthrough stripped everything but `label`/`action`/`disabled`, so Text's
Voice submenu (28 engines, radio indicators) silently couldn't exist. Now it
passes rows through to `openMenu` intact.

![Text document menu with Speak and the Voice submenu open](../.screenshots/claude/tts-system-service-4mfrd4/text-speak-menu.png)

## The Speech control panel

Mid-session Eric sent two screenshots of the Mac OS 9 Speech panel — the
Options popup, the Voice page with its rate slider, the Talking Alerts page —
and asked for that. New app means toolkit app in TypeScript, so
`js/apps/settings-speech/` is a DOM-free `view.ts` over signals: an Options
`Select` switching two pages, voice picker + speaker test button, a
Slower–Faster rate slider, and the Talking Alerts page with its phrase
checkbox, phrase picker ("Random from the list" included), alert-text
checkbox, and the classic 0/2/5/10/30/60-second delay slider.

Two pieces had to be built underneath it:

- **A `Slider` toolkit widget.** The toolkit had no range control; base.css
  already styled `input[type=range]`, so the widget is a thin numeric wrapper
  (min/max/step, `bindValue`, `onInput`). The delay slider drives a step
  *index* so it snaps to the classic stops instead of sliding through 17.
- **A rate knob in the service.** The engines don't share a native speed
  parameter, so rate is the buffer source's `playbackRate` — pitch shifts
  with it, which honestly suits a 1982 formant synth. The subtlety: duration,
  the progress LUT pacing, and the fallback end-timer all pace off wall-clock
  time, so they divide by rate too or a 2× utterance "ends" at half-heard.

Talking Alerts is the fun one: `js/tts/alerts.js` hooks `alertDialog` (a
dynamic import that no-ops when the prefs are off), waits the configured
delay, and speaks "Alert! The printer is out of paper." — and cancels itself
if you dismiss the dialog first, because an alert that keeps talking after
you've closed it is a horror movie, not a feature.

![Speech control panel, Voice page](../.screenshots/claude/tts-system-service-4mfrd4/speech-voice.png)

![Speech control panel, Talking Alerts page](../.screenshots/claude/tts-system-service-4mfrd4/speech-alerts.png)

## Verification

Headless Chromium can actually *speak* — `voice.speak()` resolved `true` with
a live 512-sample waveform, which is a stronger proof than any DOM assertion.
The Playwright run also walked the real menus (Speak → label flips to "Stop
Speaking" → back), switched the panel's Options pages through the real
`cb-select` menu, and confirmed `announceAlert` schedules against a real
`alertDialog`. One self-inflicted detour: my first menu locator guessed
`.cb-menu-item`; the system menu stamps `.cb-context-menu-item`. Thirty
seconds of grepping `menu.js` would have saved a 30-second timeout.

## Lessons

- **Factor for extraction before you need it.** The closure-factory,
  no-module-state discipline the app model enforces is why this "big" hoist
  was an afternoon, not a week.
- **Chunk upstream instead of threading downstream.** When synchronous work
  scales with user data, making the *inputs* small can beat moving the work
  off-thread — and ships today.
- **A rate knob touches everything that measures time.** Duration, progress
  pacing, fallback timers: change playback speed and audit every consumer of
  "how long is this utterance".
- **Grep the DOM you're about to locate.** Guessed selectors are the flakiest
  part of any Playwright harness.

The desktop can now read you a document in the voice of a 1982 robot, at
double speed, and interrupt itself politely when you close the window. That
feels like progress.
