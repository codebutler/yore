---
title: "The guest gets a sound card"
date: 2026-07-12T16:01:57Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_01KAvTbMY9SkrgHLZkFN7yWe
tags: [linux-wasm, virtio, audio, alsa, kernel]
summary: >
  The wasm Linux guest gets a virtio-snd sound card end to end — kernel driver,
  JS device model, cross alsa-lib, libcanberra game sounds — and every hard bug
  was invisible until we booted the real ALSA driver against the device model.
---

# The guest gets a sound card

Until today the wasm Linux guest was mute by construction. The browser side has
had a full Web Audio stack forever (Amp, FluidSynth, the TTS voices), and the
guest userspace was ready to make noise — but the machine in between had no
sound card. The virtio device set was console/blk/net/9p/wl/vsock; no
`/dev/snd`, so the GNOME games shipped with little `0001-disable-sound.patch`
stubs whose comments pointed at nix-wasm#145.

This session closed the gap at every layer: a `virtio-snd` device model in the
engine (`runtime/virtio/snd-device.js`, spec §5.14, playback-only, one s16/48kHz
stream), `CONFIG_SND_VIRTIO` + a device registration patch in the guest kernel,
a cross-built alsa-lib, an AudioWorklet sink in pc (`js/linux/guest-audio.js` →
`js/linux/pcm-worklet.js`), and — the payoff — libcanberra with a builtin ALSA
backend so iagno and four-in-a-row now build their upstream
`ca_gtk_play_for_widget` calls unmodified. The sound-stub patches are deleted.

## The device model looked done until the driver booted

The unit tests all passed: PCM_INFO answered, SET_PARAMS validated, tx buffers
consumed, statuses written. Then the first real boot ran `alsa-tone` (a tiny
deterministic 440Hz sine player) and alsa-lib said `writei: I/O error` with no
kernel error anywhere. Three separate completion-model bugs followed, none of
them visible in a spec-reading or a unit test:

1. **Pre-START buffers must stay in the ring.** The Linux driver pre-queues its
   whole ALSA buffer *before* triggering START, and only counts a period as
   elapsed when a completion arrives while the stream runs. Our device
   completed those messages instantly — so at START there was nothing left
   outstanding, no period-elapsed could ever fire, and the next `writei`
   blocked into its 10-second timeout.

2. **Completions must be paced in real time.** Holding buffers and then
   completing them all at START moved the failure, not fixed it: a whole
   buffer's worth of completions in one burst wraps ALSA's `hw_ptr` *exactly*
   back onto itself, which is indistinguishable from a stalled pointer. The
   fix is a playback clock — each buffer completes `frames/48000` after the
   previous one "played". That's also what makes `snd_pcm_writei` block like
   real hardware. (First cut had a self-defeating bug: the pump re-based the
   clock on every timer fire, so the head buffer was never due. Assign each
   buffer's due-time once, at enqueue.)

3. **Drain needs a full final period.** With writes working, `drain` failed —
   in ~187ms, not 10s. The kernel's drain timeout is `buffer_size * 1.1 /
   rate`, and the virtio driver only ever submits *complete* periods to the
   device, so a tone that isn't a period multiple leaves a tail that can never
   complete. `aplay` silence-pads before draining; now `alsa-tone` (and the
   docs) do too.

Each of these produced the same `-EIO` in userspace. The only way to tell them
apart was watching the *device side* event timeline while the real guest
played — which the node harness makes cheap: the smoke boots the actual
kernel + initramfs headlessly and asserts the sink saw SET_PARAMS/START and
**bit-exact** PCM (it even caught that C `lround` and JS `Math.round` disagree
on negative `.5`).

## Wasm keeps not being a Linux target until you make it one

alsa-lib almost cross-built. Its no-versioned-symbols fallback aliases public
names to internal ones with module-level `.symver`/`.weak`/`.set` inline asm,
and its deprecation warnings use `.gnu.warning` section asm — none of which has
a wasm encoding. Same class as the libffi/fpcast/`__unmapself` lessons: express
the alias at the C level (`__attribute__((weak, alias))`) and let the no-op
fallback handle the warnings. The fork-based pieces (dmix/dshare/dsnoop, the
shm server, UCM) failed to *link* — the no-fork musl contract doing exactly its
job — and were compiled out per the process-model rule.

libcanberra needed the inverse of nixpkgs' own wayland fix: their patch checks
`GDK_IS_X11_DISPLAY` at *runtime*, which still needs `gdkx.h` to compile — and
our GTK3 has no X11 backend at all. So the X11 metadata blocks are now guarded
behind `GDK_WINDOWING_X11` with faithful "not available" fallbacks. And because
static consumers resolve their whole link line from `.pc` files, upstream's
`libcanberra.pc` (which omits the vorbis/alsa deps that normally hide inside
the `.so`) had to be corrected to say what it actually needs.

## Lessons

- **Unit tests prove the protocol; only booting proves the driver.** All three
  completion-model bugs lived in the gap between "valid virtio responses" and
  "what `sound/virtio` actually keys its accounting on".
- **A device model's timing is part of its contract.** "Complete immediately"
  is a valid-looking implementation that breaks a real driver twice over.
- **The loud-failure contracts keep paying rent.** fork-removed-from-musl
  turned alsa-lib's dmix into a link error instead of a runtime SIGILL; the
  no-undef allow-list kept every new binary honest.

The pc half is deliberately thin: the engine sync (ENGINE_ABI 10→11 — a new
virtio device is a kernel↔engine contract change), and a lazy AudioWorklet fed
through `js/audio.js` so guest sound rides the desktop's master gain and mute
like every other app. The audible click-a-piece-hear-the-flip check waits on
the coordinated deploy: pc must ship this engine *before* the linux channel
republishes with `minEngine 11`.
