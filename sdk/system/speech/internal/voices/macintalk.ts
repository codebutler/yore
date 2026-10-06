// MacinTalk 3 voice engine — the REAL classic-Mac novelty voices (Zarvox,
// Trinoids, Cellos, Pipe Organ, …, PlainTalk 1.2, Apple/SoftVoice 1994),
// spoken by the original 68k synthesizer running under a Musashi CPU
// emulator compiled to wasm (vendor/macintalk/ — our harness, see its
// SOURCE.md; the synthesizer resources + 19 voice files ride along under
// vendor/macintalk/res + /voices). Bit-exact output, fully offline once the
// ~1.3MB of wasm+resources lazy-loads on first selection.
//
// Invoked inside the shared speech worker, on both hosts.
import { stripMarkup } from "./text.ts";
import { renderMacinTalk } from "./macintalk-render.ts";
let voice = "fred";
export default {
  id: "macintalk",
  label: "MacinTalk 3",
  configure(cfg: Readonly<Record<string, string | number | undefined>>) {
    voice = typeof cfg.voice === "string" ? cfg.voice : "fred";
  },
  async render(text: string) {
    const clean = stripMarkup(text);
    return clean ? renderMacinTalk(voice, clean) : null;
  },
};
