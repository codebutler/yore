// Path-B substrate spike: prove klatt-syn renders audio in-browser-compatible
// JS and maps cleanly to Butler's render()->{pcm:Float32Array,sampleRate}.
import * as Klatt from "./node_modules/klatt-syn/dist/Klatt.js";
import { demoFrameParms } from "./node_modules/klatt-syn/dist/DemoParms.js";

const sampleRate = 22050;
const main = { sampleRate, glottalSourceType: 0 };
// Build ~1.2s of speech-like frames: a few vowel targets so it's audibly
// formant speech, not a single steady tone. demoFrameParms is one frame; we
// vary F1/F2 across frames to sweep vowels (the classic "ee-ah-oo").
const base = demoFrameParms;
const vowels = [
  { f1:300, f2:2300 }, // ee
  { f1:700, f2:1200 }, // ah
  { f1:350, f2:800  }, // oo
];
const frames = [];
for (const v of vowels) {
  const f = structuredClone(base);
  f.oralFormantFreq = [v.f1, v.f2, base.oralFormantFreq?.[2] ?? 2800, ...(base.oralFormantFreq?.slice(3)||[])];
  for (let i=0;i<14;i++) frames.push(structuredClone(f));
}
const t0 = performance.now();
const pcm = Klatt.generateSound(main, frames); // Float32Array
const ms = (performance.now()-t0).toFixed(1);
console.log("frames:", frames.length, "samples:", pcm.length,
  "dur(s):", (pcm.length/sampleRate).toFixed(2), "render(ms):", ms,
  "isFloat32:", pcm instanceof Float32Array);
let peak=0,sum=0; for (const s of pcm){const a=Math.abs(s);if(a>peak)peak=a;sum+=a;}
console.log("peak:", peak.toFixed(3), "mean|amp|:", (sum/pcm.length).toFixed(4));

// Write a WAV so we can sanity-check it's real audio (16-bit PCM).
import { writeFileSync } from "fs";
const n=pcm.length, buf=Buffer.alloc(44+n*2);
buf.write("RIFF",0);buf.writeUInt32LE(36+n*2,4);buf.write("WAVE",8);
buf.write("fmt ",12);buf.writeUInt32LE(16,16);buf.writeUInt16LE(1,20);
buf.writeUInt16LE(1,22);buf.writeUInt32LE(sampleRate,24);
buf.writeUInt32LE(sampleRate*2,28);buf.writeUInt16LE(2,32);buf.writeUInt16LE(16,34);
buf.write("data",36);buf.writeUInt32LE(n*2,40);
for(let i=0;i<n;i++){let s=Math.max(-1,Math.min(1,pcm[i]));buf.writeInt16LE(s*32767|0,44+i*2);}
writeFileSync("klatt-spike.wav", buf);
console.log("wrote klatt-spike.wav", buf.length, "bytes");
