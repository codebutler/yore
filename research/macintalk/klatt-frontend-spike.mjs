// Text → phoneme → Klatt-frame spike: the smallest end-to-end proof that
// klatt-syn can be driven as an actual TTS (the missing front-end from the
// klatt-spike). NOT a real engine — a hand-built phoneme→formant table and a
// toy pronunciation map for a fixed demo phrase. It exists to de-risk Path B's
// front-end seam: text in, formant frames out, real audio. A production front
// end would come from the reverse-engineered MacinTalk rules (or eSpeak's
// phonemizer) feeding this same frame-builder.
//
// Run: node klatt-frontend-spike.mjs "the macintosh" out.wav
import * as Klatt from "./node_modules/klatt-syn/dist/Klatt.js";
import { demoFrameParms } from "./node_modules/klatt-syn/dist/DemoParms.js";
import { writeFileSync } from "fs";

const SR = 22050;

// Minimal phoneme inventory: [F1,F2,F3] targets (Hz), kind, default dur (s).
// Values are textbook American-English formant centers — enough to be
// recognizable, not faithful to any specific voice.
const PHON = {
  // vowels
  iy:{f:[270,2290,3010],v:1,d:.13}, ih:{f:[390,1990,2550],v:1,d:.09},
  eh:{f:[530,1840,2480],v:1,d:.10}, ae:{f:[660,1720,2410],v:1,d:.12},
  aa:{f:[730,1090,2440],v:1,d:.13}, ao:{f:[570,840,2410],v:1,d:.12},
  uw:{f:[300,870,2240],v:1,d:.13}, uh:{f:[440,1020,2240],v:1,d:.09},
  ah:{f:[640,1190,2390],v:1,d:.09}, er:{f:[490,1350,1690],v:1,d:.12},
  // sonorant consonants (voiced, formant-y)
  m:{f:[280,900,2200],v:1,d:.07}, n:{f:[280,1700,2600],v:1,d:.07},
  l:{f:[360,1300,2900],v:1,d:.06}, r:{f:[420,1300,1600],v:1,d:.06},
  w:{f:[290,610,2150],v:1,d:.05}, y:{f:[280,2200,3000],v:1,d:.05},
  // stops/fricatives (we approximate: short, low-voicing + frication)
  t:{f:[400,1700,2600],v:0,d:.05}, d:{f:[400,1700,2600],v:0,d:.05},
  k:{f:[400,2000,2600],v:0,d:.05}, s:{f:[400,1700,2600],v:0,d:.08,fric:1},
  sh:{f:[400,1800,2500],v:0,d:.08,fric:1}, h:{f:[500,1500,2500],v:0,d:.05,fric:1},
  th:{f:[400,1700,2600],v:0,d:.06,fric:1}, f:{f:[400,1300,2200],v:0,d:.07,fric:1},
};

// Toy pronunciation: word → phoneme list. Real front-end replaces this.
const LEX = {
  the:["th","ah"], macintosh:["m","ae","k","ih","n","t","aa","sh"],
  hello:["h","eh","l","ow"], world:["w","er","l","d"],
  zarvox:["z","aa","r","v","aa","k","s"], computer:["k","ah","m","p","y","uw","t","er"],
};
// fill a couple phonemes referenced above but not in PHON (fallbacks)
PHON.ow = {f:[490,900,2300],v:1,d:.12}; PHON.z={f:[400,1700,2600],v:0,d:.07,fric:1};
PHON.v={f:[400,1300,2200],v:0,d:.06,fric:1}; PHON.p={f:[400,1100,2200],v:0,d:.05};

function frame(ph, pitch) {
  const f = structuredClone(demoFrameParms);
  f.duration = ph.d;
  f.oralFormantFreq = [ph.f[0], ph.f[1], ph.f[2],
    f.oralFormantFreq?.[3] ?? 3300, f.oralFormantFreq?.[4] ?? 3750];
  // crude voiced/unvoiced shaping
  f.cascadeVoicingDb = ph.v ? 0 : -60;
  f.fricationDb = ph.fric ? -12 : (ph.v ? -40 : -24);
  f.f0 = pitch; // base pitch (Hz) — Zarvox-style monotone if held constant
  return f;
}

function synth(text, { pitch = 100 } = {}) {
  const words = text.toLowerCase().replace(/[^a-z ]/g," ").split(/\s+/).filter(Boolean);
  const frames = [];
  for (const w of words) {
    const phs = LEX[w] || [...w].map(c => c); // unknown → letters (mostly junk)
    for (const p of phs) { const ph = PHON[p]; if (ph) frames.push(frame(ph, pitch)); }
    frames.push(frame({f:[400,1500,2500],v:0,d:.06}, pitch)); // word gap
  }
  return Klatt.generateSound({ sampleRate: SR, glottalSourceType: 0 }, frames);
}

const text = process.argv[2] || "the macintosh";
const outfile = process.argv[3] || "frontend-spike.wav";
const pcm = synth(text, { pitch: 100 }); // monotone — the Zarvox trick
let peak=0; for (const s of pcm){ const a=Math.abs(s); if(a>peak)peak=a; }
console.log(`text="${text}"  frames→ ${pcm.length} samples  ${(pcm.length/SR).toFixed(2)}s  peak=${peak.toFixed(3)}`);
// 16-bit WAV
const n=pcm.length, buf=Buffer.alloc(44+n*2);
buf.write("RIFF",0);buf.writeUInt32LE(36+n*2,4);buf.write("WAVE",8);buf.write("fmt ",12);
buf.writeUInt32LE(16,16);buf.writeUInt16LE(1,20);buf.writeUInt16LE(1,22);
buf.writeUInt32LE(SR,24);buf.writeUInt32LE(SR*2,28);buf.writeUInt16LE(2,32);buf.writeUInt16LE(16,34);
buf.write("data",36);buf.writeUInt32LE(n*2,40);
for(let i=0;i<n;i++){let s=Math.max(-1,Math.min(1,pcm[i]));buf.writeInt16LE(s*32767|0,44+i*2);}
writeFileSync(outfile, buf); console.log("wrote", outfile);
