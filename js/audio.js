// Web Audio engine: master gain, analyser nodes for the visualizer,
// soundfont instrument loading, and the small set of synthesised drum
// hits used when a MIDI track is marked percussive.
//
// Reads the global `Soundfont` injected by the soundfont-player CDN script
// loaded before the module.

let audioCtx = null;
let masterGain = null;
let analyserFFT = null;
let analyserWave = null;
const instruments = new Map();

export function getAudioCtx() { return audioCtx; }
export function getMasterGain() { return masterGain; }
export function getAnalyserFFT() { return analyserFFT; }
export function getAnalyserWave() { return analyserWave; }
export function getInstruments() { return instruments; }

export function ensureAudio() {
  if (audioCtx) return;
  audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  masterGain = audioCtx.createGain();
  masterGain.gain.value = 0.8;
  masterGain.connect(audioCtx.destination);
  analyserFFT = audioCtx.createAnalyser();
  analyserFFT.fftSize = 128;
  analyserFFT.smoothingTimeConstant = 0.75;
  analyserWave = audioCtx.createAnalyser();
  analyserWave.fftSize = 512;
  masterGain.connect(analyserFFT);
  masterGain.connect(analyserWave);
}

const GM_SOUNDFONT = [
  'acoustic_grand_piano','bright_acoustic_piano','electric_grand_piano','honkytonk_piano',
  'electric_piano_1','electric_piano_2','harpsichord','clavinet',
  'celesta','glockenspiel','music_box','vibraphone',
  'marimba','xylophone','tubular_bells','dulcimer',
  'drawbar_organ','percussive_organ','rock_organ','church_organ',
  'reed_organ','accordion','harmonica','tango_accordion',
  'acoustic_guitar_nylon','acoustic_guitar_steel','electric_guitar_jazz','electric_guitar_clean',
  'electric_guitar_muted','overdriven_guitar','distortion_guitar','guitar_harmonics',
  'acoustic_bass','electric_bass_finger','electric_bass_pick','fretless_bass',
  'slap_bass_1','slap_bass_2','synth_bass_1','synth_bass_2',
  'violin','viola','cello','contrabass',
  'tremolo_strings','pizzicato_strings','orchestral_harp','timpani',
  'string_ensemble_1','string_ensemble_2','synth_strings_1','synth_strings_2',
  'choir_aahs','voice_oohs','synth_choir','orchestra_hit',
  'trumpet','trombone','tuba','muted_trumpet',
  'french_horn','brass_section','synth_brass_1','synth_brass_2',
  'soprano_sax','alto_sax','tenor_sax','baritone_sax',
  'oboe','english_horn','bassoon','clarinet',
  'piccolo','flute','recorder','pan_flute',
  'blown_bottle','shakuhachi','whistle','ocarina',
  'lead_1_square','lead_2_sawtooth','lead_3_calliope','lead_4_chiff',
  'lead_5_charang','lead_6_voice','lead_7_fifths','lead_8__bass__lead',
  'pad_1_new_age','pad_2_warm','pad_3_polysynth','pad_4_choir',
  'pad_5_bowed','pad_6_metallic','pad_7_halo','pad_8_sweep',
  'fx_1_rain','fx_2_soundtrack','fx_3_crystal','fx_4_atmosphere',
  'fx_5_brightness','fx_6_goblins','fx_7_echoes','fx_8_scifi',
  'sitar','banjo','shamisen','koto',
  'kalimba','bagpipe','fiddle','shanai',
  'tinkle_bell','agogo','steel_drums','woodblock',
  'taiko_drum','melodic_tom','synth_drum','reverse_cymbal',
  'guitar_fret_noise','breath_noise','seashore','bird_tweet',
  'telephone_ring','helicopter','applause','gunshot',
];

export function trackInstrumentName(track) {
  return GM_SOUNDFONT[track.instrument.number] || 'acoustic_grand_piano';
}

export async function loadInstrument(name) {
  if (instruments.has(name)) {
    const v = instruments.get(name);
    return v && typeof v.then === 'function' ? await v : v;
  }
  ensureAudio();
  const promise = window.Soundfont.instrument(audioCtx, name, { soundfont: 'FluidR3_GM', destination: masterGain }).catch(e => {
    console.warn('Failed to load instrument:', name, e.message);
    return null;
  });
  instruments.set(name, promise);
  const inst = await promise;
  instruments.set(name, inst);
  return inst;
}

export async function loadMidiInstruments(midi) {
  const names = new Set();
  midi.tracks.forEach(track => {
    if (track.notes.length === 0) return;
    if (track.instrument.percussion) return;
    names.add(trackInstrumentName(track));
  });
  await Promise.all([...names].map(loadInstrument));
}

export function hasAllInstrumentsLoaded(midi) {
  for (const track of midi.tracks) {
    if (track.notes.length === 0 || track.instrument.percussion) continue;
    const inst = instruments.get(trackInstrumentName(track));
    if (!inst || typeof inst.then === 'function') return false;
  }
  return true;
}

// ----- Synthesised drum kit -----

function playKick(when, v) {
  const osc = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  osc.frequency.setValueAtTime(150, when);
  osc.frequency.exponentialRampToValueAtTime(45, when + 0.14);
  g.gain.setValueAtTime(0.0001, when);
  g.gain.exponentialRampToValueAtTime(0.95 * v, when + 0.005);
  g.gain.exponentialRampToValueAtTime(0.001, when + 0.2);
  osc.connect(g); g.connect(masterGain);
  osc.start(when); osc.stop(when + 0.25);
  return osc;
}

function playSnare(when, v) {
  const osc = audioCtx.createOscillator();
  osc.type = 'triangle';
  osc.frequency.value = 210;
  const oscG = audioCtx.createGain();
  oscG.gain.setValueAtTime(0.4 * v, when);
  oscG.gain.exponentialRampToValueAtTime(0.001, when + 0.09);
  osc.connect(oscG); oscG.connect(masterGain);
  osc.start(when); osc.stop(when + 0.1);
  const bufLen = Math.floor(audioCtx.sampleRate * 0.15);
  const buf = audioCtx.createBuffer(1, bufLen, audioCtx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < bufLen; i++) d[i] = Math.random() * 2 - 1;
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  const hp = audioCtx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 1500;
  const g = audioCtx.createGain();
  g.gain.setValueAtTime(0.55 * v, when);
  g.gain.exponentialRampToValueAtTime(0.001, when + 0.12);
  src.connect(hp); hp.connect(g); g.connect(masterGain);
  src.start(when); src.stop(when + 0.15);
  return src;
}

function playHat(when, v, decay) {
  const bufLen = Math.floor(audioCtx.sampleRate * decay);
  const buf = audioCtx.createBuffer(1, bufLen, audioCtx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < bufLen; i++) d[i] = Math.random() * 2 - 1;
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  const hp = audioCtx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 7000;
  const g = audioCtx.createGain();
  g.gain.setValueAtTime(0.22 * v, when);
  g.gain.exponentialRampToValueAtTime(0.001, when + decay);
  src.connect(hp); hp.connect(g); g.connect(masterGain);
  src.start(when); src.stop(when + decay + 0.02);
  return src;
}

function playCymbal(when, v) {
  const bufLen = Math.floor(audioCtx.sampleRate * 0.6);
  const buf = audioCtx.createBuffer(1, bufLen, audioCtx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < bufLen; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / bufLen, 1.2);
  const src = audioCtx.createBufferSource();
  src.buffer = buf;
  const hp = audioCtx.createBiquadFilter();
  hp.type = 'highpass';
  hp.frequency.value = 4500;
  const g = audioCtx.createGain();
  g.gain.value = 0.28 * v;
  src.connect(hp); hp.connect(g); g.connect(masterGain);
  src.start(when); src.stop(when + 0.65);
  return src;
}

function playTom(when, v, noteNum) {
  const baseFreq = 90 + (noteNum - 41) * 18;
  const osc = audioCtx.createOscillator();
  osc.frequency.setValueAtTime(baseFreq, when);
  osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.5, when + 0.22);
  const g = audioCtx.createGain();
  g.gain.setValueAtTime(0.5 * v, when);
  g.gain.exponentialRampToValueAtTime(0.001, when + 0.28);
  osc.connect(g); g.connect(masterGain);
  osc.start(when); osc.stop(when + 0.3);
  return osc;
}

export function playDrumHit(noteNum, when, velocity) {
  const v = velocity || 0.7;
  if (noteNum === 35 || noteNum === 36) return playKick(when, v);
  if (noteNum === 38 || noteNum === 40 || noteNum === 37 || noteNum === 39) return playSnare(when, v);
  if (noteNum === 42 || noteNum === 44) return playHat(when, v, 0.05);
  if (noteNum === 46) return playHat(when, v, 0.3);
  if (noteNum >= 49 && noteNum <= 59) return playCymbal(when, v);
  if (noteNum >= 41 && noteNum <= 50) return playTom(when, v, noteNum);
  return playSnare(when, v * 0.5);
}
