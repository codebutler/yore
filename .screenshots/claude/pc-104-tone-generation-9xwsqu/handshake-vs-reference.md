# Dial-up handshake — synthesized vs. real recording

**Shows:** Spectrogram comparison (0–4 kHz, same time scale ≈62 px/s).
**Top:** the real Wikimedia recording "Dial up modem noises" by William Termini
(public domain), 28.6 s. **Bottom:** our render from the spandsp V.34 WASM modem
(`vendor/spandsp-modem/`), 14.2 s. Both show the same signatures — DTMF dial
bursts (left), the V.34 line-probe "ladder" comb, and the broadband scrambled
data carrier — because it's the same V.34 modulation, generated dynamically
rather than recorded. The "back-and-forth" (ladder → carrier → ladder → carrier)
is a real `v34_restart` renegotiation.
**Area:** js/network/ (sounds.js, modem-worker.js) + vendor/spandsp-modem/
**Used in:** PR for issue #104 · branch claude/pc-104-tone-generation-9xwsqu
**Captured:** 2026-06-26

![Synthesized handshake vs real recording spectrogram](./handshake-vs-reference.png)
