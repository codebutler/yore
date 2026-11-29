// Registry of the system's selectable voice engines. Each entry is
// metadata + a lazy import thunk, so an engine's bundle only loads when
// it's picked. A loaded engine module's default export is the engine
// object: { id, label, render(text) → {pcm, sampleRate}, load?() }.
// render is async; load() (optional) warms the engine on selection.
//
// sdk/system/speech.js drives this; voice pickers (Butler Settings, Text's
// Voice submenu) are populated straight from VOICE_ENGINES, so adding an
// engine here surfaces it everywhere.
//
// All are formant/diphone synths — instant and offline. The neural
// engines (Piper, Kokoro) were removed: in-browser ONNX inference made
// every utterance take seconds to synthesize.

const sam = () => import("./sam.ts");
const espeak = () => import("./espeak.ts");

export const VOICE_ENGINES = [
  { id: "sam", label: "SAM — 1982 robot", group: "SAM", load: sam },
  {
    id: "sam-littlerobot",
    label: "SAM — Little Robot",
    group: "SAM",
    load: sam,
    config: { speed: 92, pitch: 60, throat: 190, mouth: 190 },
  },
  {
    id: "sam-elf",
    label: "SAM — Elf",
    group: "SAM",
    load: sam,
    config: { speed: 72, pitch: 64, throat: 110, mouth: 160 },
  },
  { id: "espeak", label: "eSpeak — classic synth", group: "eSpeak", load: espeak },
  {
    id: "espeak-female",
    label: "eSpeak — female",
    group: "eSpeak",
    load: espeak,
    config: { variant: "f2" },
  },
  {
    id: "espeak-whisper",
    label: "eSpeak — whisper",
    group: "eSpeak",
    load: espeak,
    config: { variant: "whisper" },
  },
  {
    id: "dectalk",
    label: "DECtalk — '90s (Paul)",
    group: "DECtalk",
    load: () => import("./dectalk.ts"),
  },
  {
    id: "pico",
    label: "SVOX Pico — early Android",
    group: "SVOX Pico",
    load: () => import("./pico.ts"),
  },
  { id: "flite", label: "Flite — diphone (SLT)", group: "Flite", load: () => import("./flite.ts") },
  // MacinTalk 3 — the REAL classic-Mac voices (PlainTalk 1.2, 1994) run
  // bit-exact through the original 68k synthesizer under an emulator
  // (vendor/macintalk/). One shared engine module; `config.voice` picks the
  // voice file. All 19 shipped voices, each with its ORIGINAL demo phrase
  // (the text classic Mac OS spoke when you picked the voice in the Speech
  // control panel — same set the `say -v` demos used).
  ...[
    ["fred", "Fred", "I sure like being inside this fancy computer."],
    ["kathy", "Kathy", "Isn't it nice to have a computer that will talk to you?"],
    ["junior", "Junior", "My favorite food is pizza."],
    [
      "ralph",
      "Ralph",
      "The sum of the squares of the legs of a right triangle is equal to the square of the hypotenuse.",
    ],
    ["princess", "Princess", "When I grow up I'm going to be a scientist."],
    ["zarvox", "Zarvox", "That looks like a peaceful planet."],
    ["trinoids", "Trinoids", "We cannot communicate with these carbon units."],
    [
      "whisper",
      "Whisper",
      "Pssssst, hey you, Yeah you, Who do ya think I'm talking to, the mouse?",
    ],
    ["deranged", "Deranged", "I need to go on a really long vacation."],
    ["albert", "Albert", "I have a frog in my throat. No, I mean a real frog!"],
    ["bahh", "Bahh", "Do not pull the wool over my eyes."],
    [
      "boing",
      "Boing",
      "Spring has sprung, fall has fell, winter's here and it's colder than usual.",
    ],
    ["bubbles", "Bubbles", "Pull the plug! I'm drowning!"],
    [
      "cellos",
      "Cellos",
      "Doo da doo da dum dee dee doodly doo dum dum dum doo da doo da doo da doo da doo da doo da doo",
    ],
    ["pipe_organ", "Pipe Organ", "We must rejoice in this morbid voice."],
    ["bells", "Bells", "Time flies when you are having fun."],
    [
      "good_news",
      "Good News",
      "Congratulations you just won the sweepstakes and you don't have to pay income tax again.",
    ],
    [
      "bad_news",
      "Bad News",
      "The light you see at the end of the tunnel is the headlamp of a fast approaching train.",
    ],
    ["hysterical", "Hysterical", "Please stop tickling me!"],
  ].map(([voice, name, demo]) => ({
    id: `macintalk-${String(voice)}`,
    label: `MacinTalk — ${String(name)}`,
    group: "MacinTalk",
    load: () => import("./macintalk.ts"),
    config: { voice },
    demo,
  })),
];

export const DEFAULT_ENGINE = "espeak";

export function engineEntry(id: string) {
  const entry = VOICE_ENGINES.find((e) => e.id === id) ?? VOICE_ENGINES[0];
  if (!entry) throw new Error("Speech voice registry is empty");
  return entry;
}

// Engines grouped by family, in registry order, for pickers that draw group
// headers (Text's Voice submenu, the Speech panel, Butler's settings). Each
// engine gains `short` — its label minus the redundant "<Group> — " prefix —
// for rendering under a header that already names the family.
export function groupedEngines() {
  type EngineGroup = {
    group: string;
    engines: ((typeof VOICE_ENGINES)[number] & { short: string })[];
  };
  const groups: EngineGroup[] = [];
  const byName = new Map<string, EngineGroup>();
  for (const e of VOICE_ENGINES) {
    const name = e.group || "Other";
    let g = byName.get(name);
    if (!g) {
      g = { group: name, engines: [] };
      byName.set(name, g);
      groups.push(g);
    }
    const prefix = `${name} — `;
    g.engines.push({
      ...e,
      short: e.label.startsWith(prefix) ? e.label.slice(prefix.length) : e.label,
    });
  }
  return groups;
}
