# Dial-up handshake — synthesized spectrogram

**Shows:** STFT spectrogram (0–4 kHz × 4.4 s) of the full synthesized sequence,
left→right: DTMF dial of 867-5309 (7 digit bursts, two tones each) → ANSam
answer tone (solid 2100 Hz line with the phase-reversal notch at 0.45 s) → V.8
FSK warble (two-tone block toggling 1.2/2.2 kHz) → V.34 picket-fence probe
(evenly-spaced comb teeth) → QAM scrambled data carrier (broadband hiss centered
~1.8 kHz). This is the pure-Web-Audio synthesis from `js/network/modem-dsp.js`,
rendered offline the same way issue #104 validated against the windytan reference.
**Area:** js/network/ (modem-dsp.js, sounds.js)
**Used in:** PR for issue #104 · branch claude/pc-104-tone-generation-9xwsqu
**Captured:** 2026-06-26

![Synthesized dial-up handshake spectrogram](./handshake-spectrogram.png)
