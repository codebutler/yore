// Shared host imports for wine-assembly WASM instantiation.
// All runners (host.js, test/run.js, tools/render-png.js) use this.
// Real GDI with canvas backend — works with browser canvas or skia-canvas.
//
// Usage:
//   const base = createHostImports({ getMemory, renderer, resourceJson, onExit });
//   base.host.log = (ptr, len) => { ... };  // override as needed
//   const { instance } = await WebAssembly.instantiate(wasm, { host: base.host });

// In Node, use skia-canvas's Path2D so clipping behaves like a real browser.
// Also add a node-canvas-compatible sync `toBuffer('image/png')` to Canvas
// (skia-canvas's own toBuffer is async; toBufferSync is sync but takes 'png').
if (typeof globalThis.Path2D === 'undefined') {
  try {
    const sk = require('skia-canvas');
    globalThis.Path2D = sk.Path2D;
    const cproto = sk.Canvas && sk.Canvas.prototype;
    if (cproto && !cproto._toBufferShim) {
      cproto._toBufferShim = true;
      cproto.toBuffer = function (mime) {
        const fmt = (mime === 'image/jpeg' || mime === 'jpeg' || mime === 'jpg') ? 'jpg' : 'png';
        return this.toBufferSync(fmt);
      };
    }
  } catch (_) {
    globalThis.Path2D = class Path2D {
      constructor() {}
      rect() {} moveTo() {} lineTo() {} ellipse() {} closePath() {} addPath() {}
    };
  }
}
var _mu1 = typeof require !== 'undefined' ? require('./mem-utils') : (typeof window !== 'undefined' && window.memUtils || {});
var _dib = typeof require !== 'undefined' ? require('./dib') : new Proxy({}, { get: (_, k) => (typeof window !== 'undefined' && window.dibLib && window.dibLib[k]) });
var _traceFmt = typeof require !== 'undefined' ? require('./api-format') : (typeof window !== 'undefined' && window.apiFormat || null);

function createHostImports(ctx) {
  console.log("[wine-host-imports-build] mm-twips-font-logical-179");
  var _readStrA = _mu1.readStrA;
  // ctx.getMemory()    -> ArrayBuffer (late-bound)
  // ctx.renderer       -> Win98Renderer instance (optional; can be getter for late binding)
  // ctx.resourceJson   -> parsed PE resources { menus, dialogs, strings, bitmaps }
  // ctx.onExit(code)   -> called on ExitProcess
  // ctx.trace          -> Set of trace categories: 'gdi', 'msg', etc. (optional)

  const readStr = (ptr, maxLen = 512) => _readStrA(ctx.getMemory(), ptr, maxLen);
  const readStrW = (ptr, maxLen = 512) => {
    if (!ptr) return '';
    const dv = new DataView(ctx.getMemory());
    let s = '';
    for (let i = 0; i < maxLen && ptr + i * 2 + 1 < dv.byteLength; i++) {
      const c = dv.getUint16(ptr + i * 2, true);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    return s;
  };
  const _trace = ctx.trace || new Set();
  const _hex = v => '0x' + (v >>> 0).toString(16);
  const _traceFmtCtx = () => ({
    dv: new DataView(ctx.getMemory()),
    memory: ctx.getMemory(),
    ptrSpace: 'wasm',
    hex: _hex,
  });
  const _formatHostTrace = (name, args, ret) => {
    if (!_traceFmt || !_traceFmt.formatHostCall) return null;
    try { return _traceFmt.formatHostCall(name, args, ret, _traceFmtCtx()); }
    catch (_) { return null; }
  };

  // --- GDI object state ---
  // Thread workers pass ctx.sharedGdi to share the main thread's GDI handles; without
  // sharing, each worker creates disjoint _gdiObjects so GDI handles from the main
  // thread would be invisible to worker BitBlt/SelectObject (breaks e.g. CITYSCAP.SCR).
  const _sharedGdi = ctx.sharedGdi || null;
  const _handleBox = _sharedGdi ? _sharedGdi.handleBox : { next: 0x400001 };
  const _gdiObjects = _sharedGdi ? _sharedGdi._gdiObjects : {
    0x30001: { type: 'bitmap', w: 1, h: 1, pixels: new Uint8Array(4) },
    // Stock objects: GetStockObject(index) → 0x30010 + index
    0x30010: { type: 'brush', color: 0xFFFFFF },   // WHITE_BRUSH (0)
    0x30011: { type: 'brush', color: 0xC0C0C0 },   // LTGRAY_BRUSH (1)
    0x30012: { type: 'brush', color: 0x808080 },    // GRAY_BRUSH (2)
    0x30013: { type: 'brush', color: 0x404040 },    // DKGRAY_BRUSH (3)
    0x30014: { type: 'brush', color: 0x000000 },    // BLACK_BRUSH (4)
    0x30015: { type: 'null' },                      // NULL_BRUSH / HOLLOW_BRUSH (5)
    0x30016: { type: 'pen', color: 0xFFFFFF, width: 1 }, // WHITE_PEN (6)
    0x30017: { type: 'pen', color: 0x000000, width: 1 }, // BLACK_PEN (7)
    0x30018: { type: 'null' },                      // NULL_PEN (8)
    0x3001a: { type: 'font', height: 16, weight: 400, italic: 0, face: 'monospace', css: '16px "Fixedsys Excelsior", "Fixedsys", "Courier New", monospace' }, // OEM_FIXED_FONT (10)
    0x3001b: { type: 'font', height: 16, weight: 400, italic: 0, face: 'monospace', css: '16px "Fixedsys Excelsior", "Fixedsys", "Courier New", monospace' }, // ANSI_FIXED_FONT (11)
    0x3001c: { type: 'font', height: 12, weight: 400, italic: 0, face: 'sans-serif', css: '12px "W95FA", "MS Sans Serif", "Microsoft Sans Serif", Tahoma, sans-serif' }, // ANSI_VAR_FONT (12)
    0x3001d: { type: 'font', height: 12, weight: 400, italic: 0, face: 'sans-serif', css: '12px "W95FA", "MS Sans Serif", "Microsoft Sans Serif", Tahoma, sans-serif' }, // SYSTEM_FONT (13)
    0x3001e: { type: 'font', height: 12, weight: 400, italic: 0, face: 'sans-serif', css: '12px "W95FA", "MS Sans Serif", "Microsoft Sans Serif", Tahoma, sans-serif' }, // DEVICE_DEFAULT_FONT (14)
    0x3001f: { type: 'null' },                      // DEFAULT_PALETTE (15)
    0x30020: { type: 'font', height: 16, weight: 400, italic: 0, face: 'monospace', css: '16px "Fixedsys Excelsior", "Fixedsys", "Courier New", monospace' }, // SYSTEM_FIXED_FONT (16)
    0x30021: { type: 'font', height: 11, weight: 400, italic: 0, face: 'MS Sans Serif', css: '11px "W95FA", "Microsoft Sans Serif", "MS Sans Serif", Tahoma, Arial, sans-serif' }, // DEFAULT_GUI_FONT (17) — Win98 dialog font
    0x30022: { type: 'font', height: 11, weight: 700, italic: 0, face: 'MS Sans Serif', css: 'bold 11px "W95FA", "Microsoft Sans Serif", "MS Sans Serif", Tahoma, Arial, sans-serif' }, // CAPTION_FONT — used by $defwndproc_ncpaint title text
    0x30002: { type: 'brush', color: 0xFFFFFF },    // legacy default
  };
  const _dcState = _sharedGdi ? _sharedGdi._dcState : {};

  // Window DC = hwnd + 0x40000 (from BeginPaint/GetDC in WAT)
  // Window DC (whole window) = hwnd + 0xC0000 (from GetWindowDC in WAT)
  // hwnds: 0x10001+, so client DCs: 0x50001+; window DCs: 0xD0001+;
  // DDraw surface DCs: 0x200000..0x2FFFFF (slot-indexed, see IDirectDrawSurface_GetDC);
  // GDI handles: 0x400001+ (kept above the reserved DDraw range to avoid collision).
  // Desktop HWND (0x10000) → GetDC returns 0x50000, so the valid window-DC
  // range starts at 0x50000 (inclusive). Screensavers call GetDC(GetDesktopWindow())
  // to obtain a screen DC and BitBlt from it.
  const _isWindowDC = (hdc) => (hdc >= 0x50000 && hdc < 0x200000) || (hdc >= 0xD0000 && hdc < 0x200000);
  const _isWholeWindowDC = (hdc) => hdc >= 0xD0001 && hdc < 0x200000;
  const _hwndFromDC = (hdc) => _isWholeWindowDC(hdc) ? hdc - 0xC0000 : (_isWindowDC(hdc) ? hdc - 0x40000 : 0);

  // --- DC table (Phase B groundwork) ---
  // Replaces the legacy hwnd+0x40000 / hwnd+0xC0000 encoding with explicit
  // records. Handles allocated from 0x300001+ (above the 0x200000 DDraw
  // surface range, below the 0x400001 GDI handle range used by _handleBox).
  // _getDrawTarget checks _dcTable first; legacy decoders still serve any
  // hdc that wasn't allocated via _dcAlloc.
  const _dcTable = _sharedGdi ? _sharedGdi._dcTable : new Map();
  const _dcHandleBox = _sharedGdi ? _sharedGdi.dcHandleBox : { next: 0x300001, free: [] };
  // Phase-B DC table (0x300001+) encodes window/mem/screen in the record,
  // not in the handle arithmetic. Legacy _isWindowDC misses those — Comic
  // Chat PageView BitBlt dst is alloc_window_dc → 0x30000x, so present /
  // client-clip gated on _isWindowDC never ran (blank white chrome).
  const _dcRecIsWindow = (rec) =>
    !!rec && (rec.kind === "window" || rec.kind === "whole" || rec.kind === "screen" || rec.kind === "nc");
  const _isWindowDcAny = (hdc) => {
    const rec = _dcTable.get(hdc >>> 0);
    if (rec) return _dcRecIsWindow(rec);
    return _isWindowDC(hdc);
  };
  const _hwndFromDcAny = (hdc) => {
    const rec = _dcTable.get(hdc >>> 0);
    if (rec) return (rec.hwnd >>> 0) || 0;
    return _hwndFromDC(hdc);
  };
  const _defaultDcState = () => ({
    // Win32 DC defaults are BLACK_PEN + WHITE_BRUSH. Several Win98 apps rely on
    // PATCOPY before selecting a brush; using BTNFACE here paints stray gray bars.
    penColor: 0x000000, penWidth: 1, brushColor: 0xFFFFFF, selectedBrush: 0x30010,
    textColor: 0x000000, bkColor: 0xFFFFFF, bkMode: 2,
    posX: 0, posY: 0, selectedFont: 0,
  });
  const _dcAlloc = (rec) => {
    const h = _dcHandleBox.free.length ? _dcHandleBox.free.pop() : _dcHandleBox.next++;
    _dcTable.set(h, rec);
    return h;
  };
  const _dcFree = (hdc) => {
    if (!_dcTable.has(hdc)) return 0;
    _dcTable.delete(hdc);
    _dcHandleBox.free.push(hdc);
    return 1;
  };
  // Returns the per-DC GDI state (penColor, brushColor, ...). For _dcTable
  // records, the record itself carries the state. For legacy hdcs, falls
  // back to _dcState via _getDC.
  const _getDcState = (hdc) => {
    const rec = _dcTable.get(hdc);
    if (rec) return rec;
    return _getDC(hdc);
  };

  const _gdiAlloc = (obj) => { const h = _handleBox.next++; _gdiObjects[h] = obj; return h; };

  // ---- Audio master node ------------------------------------------------
  // Single GainNode per AudioContext that all voices/synths/sfx connect to.
  // Routing through a master lets recorder.js tap a MediaStreamDestination
  // alongside ac.destination without having to track every source node.
  const _getAudioMaster = (ac) => {
    if (!ac) return null;
    if (!ac._wineMaster) {
      try {
        const m = ac.createGain();
        m.connect(ac.destination);
        ac._wineMaster = m;
      } catch (_) { return ac.destination; }
    }
    return ac._wineMaster;
  };

  // ---- Voice manager ----------------------------------------------------
  // Single owner of the AudioContext + per-voice gain/pan graph. waveOut and
  // DSOUND both go through this. Each voice has a sample format and a
  // GainNode→(StereoPannerNode)→destination chain; PCM is decoded from guest
  // memory on submit and queued as AudioBufferSourceNodes.
  function _decodePcm(audioCtx, mem, ptr, len, channels, bits, rate) {
    const bps = bits / 8;
    const numSamples = (len / (bps * channels)) | 0;
    if (numSamples <= 0) return null;
    const buf = audioCtx.createBuffer(channels, numSamples, rate);
    for (let ch = 0; ch < channels; ch++) {
      const dst = buf.getChannelData(ch);
      for (let i = 0; i < numSamples; i++) {
        const off = ptr + (i * channels + ch) * bps;
        if (bits === 16) {
          const s = mem[off] | (mem[off + 1] << 8);
          dst[i] = (s > 32767 ? s - 65536 : s) / 32768;
        } else if (bits === 8) {
          dst[i] = (mem[off] - 128) / 128;
        }
      }
    }
    return buf;
  }
  const _voices = ctx._voices = {
    _next: 0x0B0001,
    _map: {},
    _ac: null,
    _unlockInstalled: false,
    _installUnlock() {
      if (this._unlockInstalled || typeof window === 'undefined') return;
      this._unlockInstalled = true;
      const unlock = () => {
        const ac = this._ac || ctx._audioCtx || this._ensureCtx(44100);
        if (ac && ac.state === 'suspended') {
          try { ac.resume(); } catch (_) {}
        }
      };
      window.addEventListener('pointerdown', unlock, { passive: true });
      window.addEventListener('keydown', unlock, { passive: true });
      window.addEventListener('click', unlock, { passive: true });
    },
    _ensureCtx(rate) {
      if (this._ac) return this._ac;
      if (ctx._audioCtx) {
        this._ac = ctx._audioCtx;
        this._installUnlock();
        return this._ac;
      }
      const AC = (typeof AudioContext !== 'undefined') ? AudioContext :
                 (typeof webkitAudioContext !== 'undefined') ? webkitAudioContext : null;
      if (!AC) return null;
      try { this._ac = new AC({ sampleRate: rate }); }
      catch (_) {
        try { this._ac = new AC(); } catch (_) { this._ac = null; }
      }
      if (this._ac) ctx._audioCtx = this._ac;
      this._installUnlock();
      return this._ac;
    },
    open(rate, channels, bits) {
      const id = this._next++;
      const v = { id, rate, channels, bits, bytesWritten: 0, nextTime: 0,
                  gain: null, pan: null, freq: rate, currentSrc: null, playStart: 0, lastDuration: 0 };
      const ac = this._ensureCtx(rate);
      if (ac) {
        v.gain = ac.createGain();
        const _master = _getAudioMaster(ac);
        try { v.pan = ac.createStereoPanner(); v.gain.connect(v.pan); v.pan.connect(_master); }
        catch (_) { v.gain.connect(_master); }
        v.nextTime = ac.currentTime;
      }
      this._map[id] = v;
      return id;
    },
    writeStream(id, ptr, len) {
      const v = this._map[id]; if (!v) return;
      v.bytesWritten += len;
      const ac = this._ac; if (!ac) return;
      try {
        const mem = new Uint8Array(ctx.getMemory());
        const buf = _decodePcm(ac, mem, ptr, len, v.channels, v.bits, v.rate);
        if (!buf) return;
        const src = ac.createBufferSource();
        src.buffer = buf;
        src.connect(v.gain || _getAudioMaster(ac));
        const t = Math.max(ac.currentTime, v.nextTime);
        src.start(t);
        v.nextTime = t + buf.duration;
      } catch (_) {}
    },
    playRing(id, ptr, len, startOff, loop) {
      const v = this._map[id]; if (!v) return;
      const ac = this._ac; if (!ac) return;
      try {
        const mem = new Uint8Array(ctx.getMemory());
        const buf = _decodePcm(ac, mem, ptr + (startOff | 0), Math.max(0, len - (startOff | 0)),
                               v.channels, v.bits, v.rate);
        if (!buf) return;
        if (v.currentSrc) { try { v.currentSrc.stop(); } catch (_) {} v.currentSrc = null; }
        const src = ac.createBufferSource();
        src.buffer = buf;
        src.loop = !!loop;
        if (v.freq && v.freq !== v.rate) src.playbackRate.value = v.freq / v.rate;
        src.connect(v.gain || _getAudioMaster(ac));
        v.playStart = ac.currentTime;
        v.lastDuration = buf.duration;
        src.start(v.playStart);
        v.currentSrc = src;
      } catch (_) {}
    },
    stop(id) {
      const v = this._map[id]; if (!v) return;
      if (v.currentSrc) { try { v.currentSrc.stop(); } catch (_) {} v.currentSrc = null; }
    },
    close(id) {
      this.stop(id);
      delete this._map[id];
    },
    getPos(id) {
      const v = this._map[id]; if (!v) return 0;
      // For STREAM voices, return total bytes written (matches old waveOut behavior).
      // For SNAPSHOT voices, derive cursor from elapsed audio time.
      if (v.currentSrc && v.lastDuration > 0 && this._ac) {
        const elapsed = this._ac.currentTime - v.playStart;
        const bytesPerSec = v.rate * v.channels * (v.bits / 8);
        const cursor = (elapsed * bytesPerSec) | 0;
        const total = (v.lastDuration * bytesPerSec) | 0;
        return total > 0 ? (cursor % total) : 0;
      }
      return v.bytesWritten;
    },
    setGain(id, g) { const v = this._map[id]; if (v && v.gain) v.gain.gain.value = g; },
    setPan(id, p)  { const v = this._map[id]; if (v && v.pan) v.pan.pan.value = p; },
    setFreq(id, hz) {
      const v = this._map[id]; if (!v) return;
      v.freq = hz || v.rate;
      if (v.currentSrc) { try { v.currentSrc.playbackRate.value = v.freq / v.rate; } catch (_) {} }
    },
  };
  _voices._installUnlock();

  // ---- MCI sequencer / MIDI bridge -------------------------------------
  const _mci = ctx._mci = ctx._mci || {
    nextId: 1,
    devices: new Map(),
  };
  if (!_mci.aliases) _mci.aliases = new Map();

  const _midiOut = ctx._midiOut = ctx._midiOut || {
    nextHandle: 0x0C0001,
    devices: new Map(),
    defaultVolume: 0xFFFFFFFF,
  };
  const _midiMasterGain = 1.0;
  const _tinySynthMasterGain = 0.35;
  const _midiSequencerNoteGain = 0.22;
  const _midiOutNoteGain = 0.30;

  const _tinySynthCtor = () => {
    if (ctx.midiBackend === 'oscillator') return null;
    if (ctx.WebAudioTinySynth) return ctx.WebAudioTinySynth;
    if (typeof WebAudioTinySynth !== 'undefined') return WebAudioTinySynth;
    if (typeof window !== 'undefined' && window.WebAudioTinySynth) return window.WebAudioTinySynth;
    if (typeof globalThis !== 'undefined' && globalThis.WebAudioTinySynth) return globalThis.WebAudioTinySynth;
    return null;
  };

  const _ensureTinySynth = (ac) => {
    const Ctor = _tinySynthCtor();
    if (!Ctor || !ac) return null;
    if (ctx._tinySynth && ctx._tinySynth.ac === ac) return ctx._tinySynth.synth;
    try {
      const synth = new Ctor({ quality: 1, useReverb: 1, voices: 64, internalcontext: 0, internalContext: 0 });
      if (synth.setAudioContext) synth.setAudioContext(ac, _getAudioMaster(ac));
      if (synth.setTsMode) synth.setTsMode(0);
      if (synth.setMasterVol) synth.setMasterVol(_tinySynthMasterGain);
      ctx._tinySynth = { ac, synth };
      console.log('[MIDI] using WebAudioTinySynth backend');
      return synth;
    } catch (e) {
      console.warn('[MIDI] WebAudioTinySynth init failed, falling back to oscillator synth:', e);
      ctx.midiBackend = 'oscillator';
      return null;
    }
  };

  const _writeStrA = (ptr, len, s) => {
    if (!ptr || !len) return;
    const mem = new Uint8Array(ctx.getMemory());
    const n = Math.max(0, Math.min(len - 1, String(s).length));
    for (let i = 0; i < n; i++) mem[ptr + i] = String(s).charCodeAt(i) & 0xFF;
    mem[ptr + n] = 0;
  };

  const _readVfsFile = (path) => {
    if (!path) return null;
    if (ctx.readFile) {
      try {
        const data = ctx.readFile(path);
        if (data && data.length) return data instanceof Uint8Array ? data : new Uint8Array(data);
      } catch (_) {}
    }
    const vfs = ctx.vfs;
    if (!vfs || !vfs.files) return null;
    const candidates = [];
    try { candidates.push(vfs._resolvePath(path)); } catch (_) {}
    candidates.push(path.toLowerCase().replace(/\//g, '\\'));
    const base = path.replace(/\//g, '\\').split('\\').pop().toLowerCase();
    for (const p of candidates) {
      const entry = vfs.files.get(p);
      if (entry && entry.data) return entry.data;
    }
    for (const [p, entry] of vfs.files) {
      const name = String(p).split('\\').pop();
      if (name === base && entry && entry.data) return entry.data;
    }
    return null;
  };

  const _extractSmfBytes = (bytes) => {
    if (!bytes || bytes.length < 14) return null;
    const u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const text4 = (p) => String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]);
    if (text4(0) === 'MThd') return u8;
    if (u8.length >= 24 && text4(0) === 'RIFF' && text4(8) === 'RMID') {
      const le32 = (p) => (u8[p] | (u8[p + 1] << 8) | (u8[p + 2] << 16) | (u8[p + 3] << 24)) >>> 0;
      let p = 12;
      while (p + 8 <= u8.length) {
        const id = text4(p);
        const size = le32(p + 4);
        const dataStart = p + 8;
        const dataEnd = dataStart + size;
        if (dataEnd > u8.length) break;
        if (id === 'data') {
          const payload = u8.subarray(dataStart, dataEnd);
          return payload.length >= 14 && String.fromCharCode(payload[0], payload[1], payload[2], payload[3]) === 'MThd'
            ? payload
            : null;
        }
        p = dataEnd + (size & 1);
      }
    }
    return null;
  };

  const _parseSmf = (bytes) => {
    const u8 = _extractSmfBytes(bytes);
    if (!u8) return null;
    const text4 = (p) => String.fromCharCode(u8[p], u8[p + 1], u8[p + 2], u8[p + 3]);
    const u16 = (p) => (u8[p] << 8) | u8[p + 1];
    const u32 = (p) => ((u8[p] << 24) | (u8[p + 1] << 16) | (u8[p + 2] << 8) | u8[p + 3]) >>> 0;
    const varLen = (state, end) => {
      let v = 0, b = 0;
      do {
        if (state.p >= end) return v;
        b = u8[state.p++];
        v = (v << 7) | (b & 0x7F);
      } while (b & 0x80);
      return v >>> 0;
    };
    const hdrLen = u32(4);
    const tracks = u16(10);
    const division = u16(12);
    if (!division || (division & 0x8000)) return null;
    const trackEvents = [];
    const tempos = [{ tick: 0, usPerQn: 500000 }];
    let p = 8 + hdrLen;
    for (let tr = 0; tr < tracks && p + 8 <= u8.length; tr++) {
      if (text4(p) !== 'MTrk') break;
      const end = Math.min(u8.length, p + 8 + u32(p + 4));
      const state = { p: p + 8 };
      let tick = 0;
      let running = 0;
      while (state.p < end) {
        tick += varLen(state, end);
        let status = u8[state.p++];
        if (status < 0x80) {
          state.p--;
          status = running;
        } else if (status < 0xF0) {
          running = status;
        }
        if (status === 0xFF) {
          const type = u8[state.p++];
          const len = varLen(state, end);
          if (type === 0x51 && len === 3 && state.p + 3 <= end) {
            const usPerQn = (u8[state.p] << 16) | (u8[state.p + 1] << 8) | u8[state.p + 2];
            const prev = tempos[tempos.length - 1];
            if (prev && prev.tick === tick) prev.usPerQn = usPerQn;
            else tempos.push({ tick, usPerQn });
          }
          state.p += len;
          continue;
        }
        if (status === 0xF0 || status === 0xF7) {
          state.p += varLen(state, end);
          continue;
        }
        const op = status & 0xF0;
        const ch = status & 0x0F;
        const a = u8[state.p++] || 0;
        const hasB = op !== 0xC0 && op !== 0xD0;
        const b = hasB ? (u8[state.p++] || 0) : 0;
        const raw = hasB ? [status, a, b] : [status, a];
        if (op === 0x90 && b > 0) trackEvents.push({ tick, type: 'on', ch, note: a, vel: b, raw });
        else if (op === 0x80 || (op === 0x90 && b === 0)) trackEvents.push({ tick, type: 'off', ch, note: a, vel: b, raw });
        else if (op === 0xC0) trackEvents.push({ tick, type: 'program', ch, program: a, raw });
        else if (op === 0xB0) trackEvents.push({ tick, type: 'cc', ch, cc: a, value: b, raw });
        else if (op === 0xE0) trackEvents.push({ tick, type: 'pitch', ch, value: ((b << 7) | a) - 8192, raw });
        else if (op === 0xD0) trackEvents.push({ tick, type: 'pressure', ch, value: a, raw });
        else if (op === 0xA0) trackEvents.push({ tick, type: 'polyPressure', ch, note: a, value: b, raw });
      }
      p = end;
    }
    tempos.sort((a, b) => a.tick - b.tick);
    const tickToSec = (tick) => {
      let sec = 0, lastTick = 0, us = 500000;
      for (const t of tempos) {
        if (t.tick > tick) break;
        sec += (t.tick - lastTick) * us / division / 1000000;
        lastTick = t.tick;
        us = t.usPerQn || us;
      }
      return sec + (tick - lastTick) * us / division / 1000000;
    };
    const events = trackEvents
      .sort((a, b) => a.tick - b.tick)
      .map(ev => ({ ...ev, time: tickToSec(ev.tick) }));
    const open = new Map();
    const notes = [];
    for (const ev of events) {
      if (ev.type === 'on') {
        const key = ev.ch + ':' + ev.note;
        if (!open.has(key)) open.set(key, []);
        open.get(key).push(ev);
      } else if (ev.type === 'off') {
        const key = ev.ch + ':' + ev.note;
        const stack = open.get(key);
        const start = stack && stack.shift();
        if (start && ev.tick > start.tick) {
          notes.push({
            start: tickToSec(start.tick),
            dur: Math.max(0.03, tickToSec(ev.tick) - tickToSec(start.tick)),
            ch: start.ch,
            note: start.note,
            vel: start.vel,
          });
        }
      }
    }
    notes.sort((a, b) => a.start - b.start);
    const tempoEvents = tempos.map(t => ({ tick: t.tick, time: tickToSec(t.tick), usPerQn: t.usPerQn }));
    const eventDuration = events.reduce((m, ev) => Math.max(m, ev.time), 0);
    const noteDuration = notes.reduce((m, n) => Math.max(m, n.start + n.dur), 0);
    const duration = Math.max(eventDuration, noteDuration);
    return { events, notes, tempos: tempoEvents, division, duration };
  };

  const _midiSchedule = (dev) => {
    if (!dev || !dev.smf || !dev.smf.notes.length) return 0;
    const ac = ctx._voices._ensureCtx(44100);
    if (!ac) return 0;
    if (ac.state === 'suspended') {
      try { ac.resume(); } catch (_) {}
    }
    const tiny = _ensureTinySynth(ac);
    if (tiny && dev.smf.events && dev.smf.events.length) {
      _midiStop(dev);
      dev.state = 'playing';
      dev.nodes = [];
      dev.tinySynth = tiny;
      dev.midiCursor = 0;
      const firstStart = ctx.trimMidiLeadIn && dev.smf.notes.length ? dev.smf.notes[0].start : 0;
      dev.midiBaseTime = ac.currentTime + 0.08 - firstStart;
      const pumpTiny = () => {
        if (!dev || dev.state !== 'playing') return;
        const events = dev.smf.events;
        const until = ac.currentTime + 0.85;
        let scheduled = 0;
        while (dev.midiCursor < events.length &&
               dev.midiBaseTime + events[dev.midiCursor].time <= until &&
               scheduled < 1024) {
          const ev = events[dev.midiCursor++];
          try { tiny.send(ev.raw, dev.midiBaseTime + ev.time); } catch (_) {}
          scheduled++;
        }
        if (dev.midiCursor >= events.length && dev.scheduler) {
          clearInterval(dev.scheduler);
          dev.scheduler = null;
        }
      };
      pumpTiny();
      dev.scheduler = setInterval(pumpTiny, 100);
      if (dev.timer) clearTimeout(dev.timer);
      dev.timer = setTimeout(() => {
        if (dev.scheduler) { clearInterval(dev.scheduler); dev.scheduler = null; }
        if (dev.state === 'playing') dev.state = 'stopped';
        dev.timer = null;
      }, Math.max(1, (dev.smf.duration - firstStart) * 1000 + 100));
      return 0;
    }
    _midiStop(dev);
    dev.state = 'playing';
    dev.nodes = [];
    dev.midiCursor = 0;
    const master = ac.createGain();
    master.gain.value = _midiMasterGain;
    master.connect(_getAudioMaster(ac));
    dev.nodes.push(master);
    const firstStart = ctx.trimMidiLeadIn && dev.smf.notes.length ? dev.smf.notes[0].start : 0;
    dev.midiBaseTime = ac.currentTime + 0.08 - firstStart;
    const scheduleOne = (n) => {
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      const freq = 440 * Math.pow(2, (n.note - 69) / 12);
      const start = dev.midiBaseTime + n.start;
      const end = start + Math.min(n.dur, 8);
      osc.type = n.ch === 9 ? 'square' : 'triangle';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.002, (n.vel / 127) * _midiSequencerNoteGain), start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      osc.connect(gain);
      gain.connect(master);
      try {
        osc.start(start);
        osc.stop(end + 0.03);
        osc.onended = () => {
          try { osc.disconnect(); } catch (_) {}
          try { gain.disconnect(); } catch (_) {}
        };
        dev.nodes.push(osc);
      } catch (_) {}
    };
    const pump = () => {
      if (!dev || dev.state !== 'playing') return;
      const notes = dev.smf.notes;
      const until = ac.currentTime + 0.85;
      let scheduled = 0;
      while (dev.midiCursor < notes.length &&
             dev.midiBaseTime + notes[dev.midiCursor].start <= until &&
             scheduled < 512) {
        scheduleOne(notes[dev.midiCursor++]);
        scheduled++;
      }
      if (dev.midiCursor >= notes.length && dev.scheduler) {
        clearInterval(dev.scheduler);
        dev.scheduler = null;
      }
    };
    pump();
    dev.scheduler = setInterval(pump, 100);
    if (dev.timer) clearTimeout(dev.timer);
    dev.timer = setTimeout(() => {
      if (dev.scheduler) { clearInterval(dev.scheduler); dev.scheduler = null; }
      if (dev.state === 'playing') dev.state = 'stopped';
      dev.timer = null;
    }, Math.max(1, dev.smf.duration * 1000 + 100));
    return 0;
  };

  function _midiStop(dev) {
    if (!dev) return;
    if (dev.scheduler) { clearInterval(dev.scheduler); dev.scheduler = null; }
    if (dev.timer) { clearTimeout(dev.timer); dev.timer = null; }
    if (dev.tinySynth) {
      for (let ch = 0; ch < 16; ch++) {
        try {
          if (dev.tinySynth.allSoundOff) dev.tinySynth.allSoundOff(ch);
          else dev.tinySynth.send([0xB0 | ch, 120, 0], 0);
        } catch (_) {}
      }
      dev.tinySynth = null;
    }
    if (dev.master && dev.master.gain) dev.master.gain.value = 0;
    if (dev.nodes) {
      for (const n of dev.nodes) {
        try { if (n.stop) n.stop(0); } catch (_) {}
        try { if (n.disconnect) n.disconnect(); } catch (_) {}
      }
    }
    dev.nodes = [];
    dev.state = 'stopped';
  }

  const _midiOutGainValue = (volume) => {
    const left = volume & 0xFFFF;
    const right = (volume >>> 16) & 0xFFFF;
    return Math.max(0, Math.min(1, ((left + right) / 2) / 0xFFFF));
  };

  const _midiOutEnsureMaster = (dev, ac) => {
    if (dev.master && !dev.master.disconnected) return dev.master;
    const master = ac.createGain();
    master.gain.value = _midiMasterGain * _midiOutGainValue(dev.volume);
    master.connect(_getAudioMaster(ac));
    dev.master = master;
    return master;
  };

  const _midiOutStopNote = (dev, key) => {
    const voice = dev && dev.active && dev.active.get(key);
    if (!voice) return;
    dev.active.delete(key);
    const ac = ctx._voices && ctx._voices._ac;
    const now = ac ? ac.currentTime : 0;
    try { voice.gain.gain.cancelScheduledValues && voice.gain.gain.cancelScheduledValues(now); } catch (_) {}
    try { voice.gain.gain.setValueAtTime(Math.max(0.0001, voice.gain.gain.value || 0.0001), now); } catch (_) {}
    try { voice.gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.04); } catch (_) {}
    try { voice.osc.stop(now + 0.06); } catch (_) {}
  };

  const _midiOutResetDevice = (dev) => {
    if (!dev) return 5; // MMSYSERR_INVALHANDLE
    for (const key of Array.from(dev.active.keys())) _midiOutStopNote(dev, key);
    if (dev.master) {
      try { dev.master.disconnect(); } catch (_) {}
      dev.master = null;
    }
    return 0;
  };

  const _midiOutNoteOn = (dev, ch, note, vel) => {
    if (!dev || !vel) return 5;
    const ac = ctx._voices._ensureCtx(44100);
    if (!ac) return 0;
    if (ac.state === 'suspended') {
      try { ac.resume(); } catch (_) {}
    }
    const key = ch + ':' + note;
    _midiOutStopNote(dev, key);
    const master = _midiOutEnsureMaster(dev, ac);
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    const freq = 440 * Math.pow(2, (note - 69) / 12);
    const now = ac.currentTime;
    osc.type = ch === 9 ? 'square' : 'triangle';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(Math.max(0.002, (vel / 127) * _midiOutNoteGain), now + 0.01);
    osc.connect(gain);
    gain.connect(master);
    try {
      osc.start(now);
      dev.active.set(key, { osc, gain });
    } catch (_) {}
    return 0;
  };

  const _midiOutTinySend = (dev, raw) => {
    const ac = ctx._voices._ensureCtx(44100);
    const tiny = _ensureTinySynth(ac);
    if (!tiny) return false;
    if (ac && ac.state === 'suspended') {
      try { ac.resume(); } catch (_) {}
    }
    try {
      tiny.send(raw, ac ? ac.currentTime : 0);
      dev.tinySynth = tiny;
      return true;
    } catch (_) {
      return false;
    }
  };

  const _mciTokenize = (s) => {
    const out = [];
    String(s || '').replace(/"([^"]*)"|(\S+)/g, (_, q, bare) => {
      out.push(q != null ? q : bare);
      return '';
    });
    return out;
  };

  const _mciCommand = (hostId, command, flags, paramsWa) => {
    const dev = _mci.devices.get(hostId >>> 0);
    if (!dev) return 0x106; // MCIERR_INVALID_DEVICE_ID
    switch (command >>> 0) {
      case 0x0804: // MCI_CLOSE
        _midiStop(dev);
        _mci.devices.delete(hostId >>> 0);
        return 0;
      case 0x0806: // MCI_PLAY
        if (dev.type === 'sequencer') {
          console.log(`[MCI] play sequencer id=${hostId >>> 0} element="${dev.element || ''}" notes=${dev.smf ? dev.smf.notes.length : 0}`);
        }
        return _midiSchedule(dev);
      case 0x0808: // MCI_STOP
      case 0x0809: // MCI_PAUSE
        _midiStop(dev);
        return 0;
      case 0x0855: // MCI_RESUME
        return _midiSchedule(dev);
      case 0x0814: { // MCI_STATUS
        if (paramsWa) {
          const dv = new DataView(ctx.getMemory());
          const item = dv.getUint32(paramsWa + 8, true);
          let ret = 0;
          if (item === 4) ret = dev.state === 'playing' ? 526 : 525; // MCI_STATUS_MODE
          else if (item === 1) ret = Math.max(0, Math.round(((dev.smf && dev.smf.duration) || 0) * 1000));
          else if (item === 2) ret = 0;
          else if (item === 3) ret = 1;
          dv.setUint32(paramsWa + 4, ret >>> 0, true);
        }
        return 0;
      }
      default:
        return 0;
    }
  };

  const _mciStringCommand = (cmdWa, retWa, retLen) => {
    const cmd = cmdWa ? readStr(cmdWa, 512).trim() : '';
    if (!cmd) return 0;
    const tokens = _mciTokenize(cmd);
    const verb = (tokens[0] || '').toLowerCase();
    const lower = tokens.map(t => String(t).toLowerCase());
    const tokenAfter = (name) => {
      const i = lower.indexOf(name);
      return i >= 0 && i + 1 < tokens.length ? tokens[i + 1] : '';
    };
    if (verb === 'open') {
      let element = '';
      let type = tokenAfter('type');
      const alias = tokenAfter('alias');
      if (!type && lower[1] === 'sequencer') type = 'sequencer';
      if (tokens[1] && lower[1] !== 'type' && lower[1] !== 'alias' && lower[1] !== 'sequencer') element = tokens[1];
      if (!type && /\.m(id|idi|rmi)$/i.test(element)) type = 'sequencer';
      const data = _readVfsFile(element);
      const isSeq = type === 'sequencer' || /\.m(id|idi|rmi)$/i.test(element);
      const id = _mci.nextId++;
      const dev = {
        id,
        type: isSeq ? 'sequencer' : (type || 'auto'),
        element,
        smf: isSeq && data ? _parseSmf(data) : null,
        state: 'stopped',
        nodes: [],
        timer: null,
      };
      _mci.devices.set(id, dev);
      _mci.aliases.set(alias || String(id), id);
      if (dev.type === 'sequencer') {
        console.log(`[MCI] open sequencer id=${id} element="${element || ''}" alias="${alias || ''}" notes=${dev.smf ? dev.smf.notes.length : 0}`);
      }
      return 0;
    }
    const name = tokens[1] || '';
    const id = _mci.aliases.get(name) || (Number(name) >>> 0);
    const dev = _mci.devices.get(id);
    if (!dev) return 0x106; // MCIERR_INVALID_DEVICE_ID
    if (verb === 'play') return _mciCommand(id, 0x0806, 0, 0);
    if (verb === 'stop' || verb === 'pause') return _mciCommand(id, verb === 'pause' ? 0x0809 : 0x0808, 0, 0);
    if (verb === 'resume') return _mciCommand(id, 0x0855, 0, 0);
    if (verb === 'close') {
      for (const [alias, aliasId] of Array.from(_mci.aliases.entries())) {
        if (aliasId === id) _mci.aliases.delete(alias);
      }
      return _mciCommand(id, 0x0804, 0, 0);
    }
    if (verb === 'status') {
      const item = lower.includes('length') ? 'length' :
                   lower.includes('position') ? 'position' :
                   lower.includes('mode') ? 'mode' :
                   lower.includes('tracks') ? 'tracks' : '';
      let value = '';
      if (item === 'length') value = String(Math.max(0, Math.round(((dev.smf && dev.smf.duration) || 0) * 1000)));
      else if (item === 'position') value = '0';
      else if (item === 'mode') value = dev.state === 'playing' ? 'playing' : 'stopped';
      else if (item === 'tracks') value = '1';
      _writeStrA(retWa, retLen, value);
      return 0;
    }
    return 0;
  };

  const _mciOpen = (deviceTypeOrWa, elementWa, flags, isWide) => {
    const read = isWide ? readStrW : readStr;
    let type = '';
    if ((flags & 0x1000) === 0 && deviceTypeOrWa) {
      try { type = read(deviceTypeOrWa, 64).toLowerCase(); } catch (_) { type = ''; }
    } else if (deviceTypeOrWa) {
      type = String(deviceTypeOrWa >>> 0);
    }
    let element = elementWa ? read(elementWa, 260) : '';
    const typeLooksMidiFile = /\.m(id|idi|rmi)$/i.test(type);
    if (!element && typeLooksMidiFile) {
      element = type;
      type = 'sequencer';
    }
    const lower = element.toLowerCase();
    const isMidi = type === 'sequencer' || /\.m(id|idi|rmi)$/.test(lower);
    const data = _readVfsFile(element);
    const id = _mci.nextId++;
    const dev = {
      id,
      type: isMidi ? 'sequencer' : (type || 'auto'),
      element,
      smf: isMidi && data ? _parseSmf(data) : null,
      state: 'stopped',
      nodes: [],
      timer: null,
    };
    _mci.devices.set(id, dev);
    if (isMidi) {
      console.log(`[MCI] open sequencer id=${id} element="${element || ''}" notes=${dev.smf ? dev.smf.notes.length : 0}`);
    }
    return id;
  };

  const _getDC = (hdc) => {
    if (!_dcState[hdc]) _dcState[hdc] = { penColor: 0x000000, penWidth: 1, brushColor: 0xFFFFFF, selectedBrush: 0x30010, textColor: 0x000000, bkColor: 0xFFFFFF, bkMode: 2, posX: 0, posY: 0, selectedFont: 0 };
    return _dcState[hdc];
  };

  // Build CSS font string from device-pixel size + LOGFONT face/weight.
  const _buildCssFont = (pxHeight, weight, italic, face) => {
    const sz = Math.max(8, Math.abs(pxHeight) || 13);
    const parts = [];
    if (italic) parts.push('italic');
    if (weight >= 700) parts.push('bold');
    parts.push(sz + 'px');
    // Map Win32 face names to CSS
    const W95 = '"W95FA", "Microsoft Sans Serif", "MS Sans Serif", Tahoma, sans-serif';
    const FSX = '"Fixedsys Excelsior", "Fixedsys", "Courier New", monospace';
    const faceMap = { 'ms sans serif': W95, 'microsoft sans serif': W95, 'ms serif': 'serif',
      'fixedsys': FSX, 'courier': FSX, 'courier new': FSX, 'terminal': FSX, 'fixed': FSX,
      'system': W95, 'tahoma': W95, 'ms shell dlg': W95, 'ms shell dlg 2': W95,
      'arial': 'Arial, sans-serif', 'times new roman': '"Times New Roman", serif',
      'verdana': 'Verdana, sans-serif' };
    const lower = (face || '').toLowerCase();
    parts.push(faceMap[lower] || face || 'sans-serif');
    return parts.join(' ');
  };

  // Realize LOGFONT lfHeight into device pixels for the DC's map mode.
  // Comic Chat balloons use CreateFont(400, …) under MM_TWIPS (400 twips ≈ 27px
  // at 96dpi). Treating 400 as CSS px made measure/draw ~15× too big and broke
  // SplitHeight (nToCopy = end - m_str underflow → CRT strncpy pad forever).
  // lfHeight>96 is treated as twips even on MM_TEXT — InitializeFonts briefly
  // measures balloon fonts before the PageView DC is switched to MM_TWIPS.
  const _deviceFontPx = (hdc, lfHeight) => {
    const h = Math.abs(lfHeight | 0) || 13;
    const dc = _getDcState(hdc);
    const mode = (dc && dc.mapMode) | 0;
    if (mode > 1) {
      const p0 = _lpToDp(dc, 0, 0);
      const p1 = _lpToDp(dc, 0, h);
      return Math.max(8, Math.abs(p1.y - p0.y) || Math.round(h * 96 / 1440));
    }
    if (h > 96) return Math.max(8, Math.round((h * 96) / 1440));
    return Math.max(8, h);
  };

  // Resolve the CSS font string for a DC's currently selected font
  const _resolveFont = (hdc) => {
    const dc = _getDcState(hdc);
    if (dc.selectedFont) {
      const font = _gdiObjects[dc.selectedFont];
      if (font) {
        const px = _deviceFontPx(hdc, font.height);
        if (font._cssPx !== px) {
          font._cssPx = px;
          font.css = _buildCssFont(px, font.weight, font.italic, font.face);
        }
        if (font.css) return font.css;
      }
    }
    return '13px monospace'; // system default
  };

  // Device-pixel text width → DC logical units (Win32 GetTextExtent contract).
  const _pxWidthToLogical = (hdc, pxWidth) => {
    const dc = _getDcState(hdc);
    if (pxWidth <= 0) return 0;
    const fontObj = dc.selectedFont ? _gdiObjects[dc.selectedFont] : null;
    const lfH = fontObj ? Math.abs(fontObj.height | 0) : 0;
    const mode = (dc.mapMode | 0);
    // MM_TWIPS (or twip-sized LOGFONT on MM_TEXT during Comic Chat font init).
    if (mode > 1) {
      const a = _dpToLp(dc, 0, 0);
      const b = _dpToLp(dc, pxWidth, 0);
      return Math.max(0, Math.abs(b.x - a.x) | 0);
    }
    if (lfH > 96) {
      // No map-mode extents yet — scale 96dpi device px → twips.
      return Math.max(0, Math.round(pxWidth * (1440 / 96)) | 0);
    }
    return pxWidth | 0;
  };

  // Create an offscreen canvas (works in browser and Node with skia-canvas)
  const _createOffscreen = (w, h) => {
    if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
    try { const { Canvas } = require('skia-canvas'); return new Canvas(w, h); }
    catch (e) { return null; }
  };

  // Lazily create + white-fill a memory-DC bitmap's backing canvas.
  //
  // A freshly created OffscreenCanvas starts fully TRANSPARENT (0,0,0,0) —
  // GDI has no alpha channel, so our transparent-black default silently acts
  // as opaque black the moment any ROP reads it back via getImageData (AND
  // with 0 stays 0; the SRCCOPY/putImageData paths force alpha=255 anyway).
  // Real Win32 apps that build a scratch bitmap for the classic AND-then-
  // PAINT masked-sprite technique (Comic Chat's avatar preview: StretchDIBits
  // SRCAND punches a hole, a follow-up SRCPAINT fills it with color) rely on
  // the destination already holding a defined "paper" color before the AND —
  // on real Windows that's whatever CreateCompatibleBitmap happened to return,
  // which in practice is very rarely black. Comic Chat's DEBUG build never
  // issues an explicit PatBlt/FillRect on this scratch bitmap before masking
  // it (confirmed via cb.wine.treeDebug tracing — zero fill calls, and the
  // SRCPAINT follow-up call itself never reaches the host either, likely lost
  // to a VC++ debug ASSERT mid-function that our environment's auto-IDIGNORE
  // doesn't fully unwind from), so with a transparent-black default the mask
  // rect renders as a solid black box instead of the intended character
  // silhouette. Defaulting a bitmap's SCRATCH canvas to white — the standard
  // "blank paper" GDI convention this app's whole comic-page aesthetic uses —
  // fixes the AND stage's math without touching window/surface back-canvases
  // (a completely different `_getDrawTarget` branch) and without affecting
  // any bitmap that DOES get real content: `_syncDibSection`/LoadBitmap/
  // CreateDIBitmap callers overwrite every pixel right after this runs.
  const _ensureBitmapCanvas = (bmp) => {
    if (bmp.canvas) return bmp.canvas;
    const canvas = _createOffscreen(bmp.w || 1, bmp.h || 1);
    if (canvas) {
      const bc = canvas.getContext('2d', { willReadFrequently: true });
      bc.fillStyle = '#fff';
      bc.fillRect(0, 0, canvas.width, canvas.height);
    }
    bmp.canvas = canvas;
    return canvas;
  };

  // --- DDraw surface DC ↔ canvas routing ---
  // Surface DCs live in [0x200000, 0x300000) with hdc = 0x200000 + slot.
  // GDI drawn via these hdcs must end up in the surface's native-bpp DIB so
  // Blt/Flip/Present pick up the pixels. We keep a per-slot RGBA offscreen
  // canvas, seed it from the DIB at GetDC (DIB→canvas), let GDI write it
  // freely, then commit back to the DIB at ReleaseDC (canvas→DIB).
  const DX_OBJECTS_WA = 0x07FF0000;
  const DX_ENTRY_SIZE = 32;
  const _surfaceCanvases = new Map(); // slot → { canvas, w, h, ctx2d }
  const _dxPresentedSignatures = new Map();
  const _isSurfaceDC = (hdc) => hdc >= 0x200000 && hdc < 0x300000;
  const _surfaceSlotFromHDC = (hdc) => hdc - 0x200000;

  // Read surface fields from DX_OBJECTS entry. Returns null if slot is not a surface.
  const _surfaceInfo = (slot) => {
    const mem = ctx.getMemory && ctx.getMemory();
    if (!mem) return null;
    const dv = new DataView(mem);
    const entry = DX_OBJECTS_WA + slot * DX_ENTRY_SIZE;
    const type = dv.getUint32(entry, true);
    if (type !== 2) return null; // 2 = DDSurface
    return {
      slot,
      w: dv.getUint16(entry + 12, true),
      h: dv.getUint16(entry + 14, true),
      bpp: dv.getUint16(entry + 16, true),
      pitch: dv.getUint16(entry + 18, true),
      dibWa: dv.getUint32(entry + 20, true),
    };
  };

  const _getSurfaceCanvas = (slot) => {
    const info = _surfaceInfo(slot);
    if (!info || info.w === 0 || info.h === 0) return null;
    let cached = _surfaceCanvases.get(slot);
    if (!cached || cached.w !== info.w || cached.h !== info.h) {
      const canvas = _createOffscreen(info.w, info.h);
      if (!canvas) return null;
      cached = { canvas, w: info.w, h: info.h, ctx2d: canvas.getContext('2d', { willReadFrequently: true }) };
      _surfaceCanvases.set(slot, cached);
    }
    return { ...cached, info };
  };

  // Copy DIB pixels → canvas (RGBA). Handles 16bpp (RGB565) and 32bpp (XRGB).
  // 8bpp is skipped for now — we'd need to read dx_primary_pal_wa global.
  const _dibToSurfaceCanvas = (slot) => {
    const sc = _getSurfaceCanvas(slot);
    if (!sc || !sc.info.dibWa) return;
    const { w, h, bpp, pitch, dibWa } = sc.info;
    const mem = ctx.getMemory();
    const dib = new Uint8Array(mem, dibWa, pitch * h);
    const img = sc.ctx2d.createImageData(w, h);
    const rgba = img.data;
    if (bpp === 32) {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const si = y * pitch + x * 4, di = (y * w + x) * 4;
          rgba[di]     = dib[si + 2]; // B→R (XRGB little-endian: B,G,R,X)
          rgba[di + 1] = dib[si + 1];
          rgba[di + 2] = dib[si];
          rgba[di + 3] = 255;
        }
      }
    } else if (bpp === 16) {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const si = y * pitch + x * 2, di = (y * w + x) * 4;
          const px = dib[si] | (dib[si + 1] << 8);
          rgba[di]     = ((px >> 11) & 0x1F) * 255 / 31 | 0;
          rgba[di + 1] = ((px >> 5) & 0x3F) * 255 / 63 | 0;
          rgba[di + 2] = (px & 0x1F) * 255 / 31 | 0;
          rgba[di + 3] = 255;
        }
      }
    } else if (bpp === 8) {
      const palWa = _getPrimaryPalWa();
      const pal = palWa ? new Uint8Array(mem, palWa, 1024) : null;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const idx = dib[y * pitch + x];
          const di = (y * w + x) * 4;
          if (pal) {
            const pi = idx * 4;
            rgba[di]     = pal[pi];
            rgba[di + 1] = pal[pi + 1];
            rgba[di + 2] = pal[pi + 2];
          } else {
            rgba[di] = rgba[di + 1] = rgba[di + 2] = idx;
          }
          rgba[di + 3] = 255;
        }
      }
    } else {
      // 4bpp/1bpp: opaque black.
      for (let i = 3; i < rgba.length; i += 4) rgba[i] = 255;
    }
    sc.ctx2d.putImageData(img, 0, 0);
  };

  const _getPrimaryPalWa = () => {
    const e = ctx.exports;
    if (e && e.get_dx_primary_pal_wa) return e.get_dx_primary_pal_wa() >>> 0;
    return 0;
  };

  const _firstNonZeroByte = (wa, len) => {
    if (!wa || len <= 0) return -1;
    try {
      const mem = new Uint8Array(ctx.getMemory(), wa, len);
      for (let i = 0; i < mem.length; i++) {
        if (mem[i] !== 0) return i;
      }
    } catch (_) {}
    return -1;
  };

  const _surfacePresentSignature = (surface) => {
    if (!surface || !surface.dibWa || !surface.bytes) return '';
    let h = 2166136261 >>> 0;
    const mix = (v) => {
      h ^= v & 0xFF;
      h = Math.imul(h, 16777619) >>> 0;
    };
    try {
      const mem = new Uint8Array(ctx.getMemory());
      const step = Math.max(1, surface.pitch >>> 2);
      for (let i = 0; i < surface.bytes; i += step) mix(mem[surface.dibWa + i]);
      mix(mem[surface.dibWa + surface.bytes - 1]);
      const palWa = surface.bpp === 8 ? _getPrimaryPalWa() : 0;
      if (palWa) {
        for (let i = 0; i < 1024; i += 16) {
          mix(mem[palWa + i]);
          mix(mem[palWa + i + 1]);
          mix(mem[palWa + i + 2]);
        }
      }
    } catch (_) {}
    return `${surface.slot}:${surface.w}x${surface.h}:${surface.bpp}:${h}`;
  };

  const _presentDxSurfaceToMainWindow = (surface) => {
    const e = ctx.exports;
    if (!e || !e.get_main_hwnd || !surface || !surface.dibWa) return 0;
    const hwnd = e.get_main_hwnd() >>> 0;
    if (!hwnd) return 0;

    if (ctx.renderer && ctx.renderer.getWindowCanvas) {
      const wc = ctx.renderer.getWindowCanvas(hwnd);
      if (wc && wc.ctx) {
        const win = ctx.renderer.windows && ctx.renderer.windows[hwnd];
        const mem = new Uint8Array(ctx.getMemory());
        let dxLayer = win && win._dxFrameLayer;
        if (!dxLayer || dxLayer.w !== surface.w || dxLayer.h !== surface.h) {
          const canvas = _createOffscreen(surface.w, surface.h);
          dxLayer = canvas ? {
            canvas,
            ctx: canvas.getContext('2d', { willReadFrequently: true }),
            w: surface.w,
            h: surface.h,
          } : null;
          if (win) win._dxFrameLayer = dxLayer;
        }
        const targetCtx = dxLayer ? dxLayer.ctx : wc.ctx;
        const img = targetCtx.createImageData(surface.w, surface.h);
        const data = img.data;
        const palWa = _getPrimaryPalWa();
        for (let y = 0; y < surface.h; y++) {
          const srcRow = surface.dibWa + y * surface.pitch;
          for (let x = 0; x < surface.w; x++) {
            const di = (y * surface.w + x) * 4;
            let r = 0, g = 0, b = 0;
            if (surface.bpp === 8) {
              const idx = mem[srcRow + x];
              if (palWa) {
                const pi = palWa + idx * 4;
                r = mem[pi];
                g = mem[pi + 1];
                b = mem[pi + 2];
              } else {
                r = g = b = idx;
              }
            } else if (surface.bpp === 16) {
              const px = mem[srcRow + x * 2] | (mem[srcRow + x * 2 + 1] << 8);
              r = ((px >> 11) & 0x1F) * 255 / 31 | 0;
              g = ((px >> 5) & 0x3F) * 255 / 63 | 0;
              b = (px & 0x1F) * 255 / 31 | 0;
            } else if (surface.bpp === 24) {
              b = mem[srcRow + x * 3];
              g = mem[srcRow + x * 3 + 1];
              r = mem[srcRow + x * 3 + 2];
            } else if (surface.bpp === 32) {
              b = mem[srcRow + x * 4];
              g = mem[srcRow + x * 4 + 1];
              r = mem[srcRow + x * 4 + 2];
            }
            data[di] = r;
            data[di + 1] = g;
            data[di + 2] = b;
            data[di + 3] = 255;
          }
        }
        targetCtx.putImageData(img, 0, 0);
        if (!dxLayer) wc.ctx.putImageData(img, 0, 0);
        if (win) win.clientPainted = true;
        ctx.renderer.scheduleRepaint && ctx.renderer.scheduleRepaint();
        return 1;
      }
    }

    if (typeof host.gdi_set_dib_to_device !== 'function') return 0;

    const mem = ctx.getMemory();
    const dv = new DataView(mem);
    const bmiWa = 0x0000AD40;
    const palWa = _getPrimaryPalWa();
    const bmiLen = 40 + (surface.bpp <= 8 ? 1024 : 12);
    new Uint8Array(mem, bmiWa, bmiLen).fill(0);
    dv.setUint32(bmiWa, 40, true);
    dv.setInt32(bmiWa + 4, surface.w | 0, true);
    dv.setInt32(bmiWa + 8, -surface.h, true);
    dv.setUint16(bmiWa + 12, 1, true);
    dv.setUint16(bmiWa + 14, surface.bpp, true);
    if (surface.bpp <= 8 && palWa) {
      const pal = new Uint8Array(mem, palWa, 1024);
      const bmi = new Uint8Array(mem, bmiWa + 40, 1024);
      for (let i = 0; i < 256; i++) {
        const pi = i * 4;
        bmi[pi] = pal[pi + 2];     // RGBQUAD blue
        bmi[pi + 1] = pal[pi + 1]; // green
        bmi[pi + 2] = pal[pi];     // red
      }
    } else if (surface.bpp === 16) {
      dv.setUint32(bmiWa + 16, 3, true); // BI_BITFIELDS
      dv.setUint32(bmiWa + 40, 0xF800, true);
      dv.setUint32(bmiWa + 44, 0x07E0, true);
      dv.setUint32(bmiWa + 48, 0x001F, true);
    }

    host.gdi_set_dib_to_device(
      hwnd + 0x40000,
      0, 0,
      surface.w, surface.h,
      0, 0,
      0, surface.h,
      surface.dibWa,
      bmiWa,
      0);
    return 1;
  };

  const _presentBestDxOffscreen = (force = false) => {
    const primary = [];
    const offscreen = [];
    for (let slot = 0; slot < 32; slot++) {
      const info = _surfaceInfo(slot);
      if (!info || !info.dibWa || !info.w || !info.h) continue;
      const flags = new DataView(ctx.getMemory()).getUint32(DX_OBJECTS_WA + slot * DX_ENTRY_SIZE + 28, true);
      const surface = { ...info, flags, bytes: info.pitch * info.h };
      if (flags & 1) primary.push(surface);
      else if (flags & 4) offscreen.push(surface);
    }

    const presentIfChanged = (surface) => {
      const sig = _surfacePresentSignature(surface);
      if (!force && _dxPresentedSignatures.get(surface.slot) === sig) return 0;
      const r = _presentDxSurfaceToMainWindow(surface);
      if (r) _dxPresentedSignatures.set(surface.slot, sig);
      return r;
    };

    const visiblePrimary = primary.find(p => _firstNonZeroByte(p.dibWa, p.bytes) >= 0);
    if (visiblePrimary) return presentIfChanged(visiblePrimary);

    for (const p of primary) {
      const candidate = offscreen.find(s =>
        s.w === p.w &&
        s.h === p.h &&
        s.bpp === p.bpp &&
        _firstNonZeroByte(s.dibWa, s.bytes) >= 0);
      if (candidate) return presentIfChanged(candidate);
    }

    const fallback = offscreen.find(s =>
      s.w >= 320 &&
      s.h >= 200 &&
      _firstNonZeroByte(s.dibWa, s.bytes) >= 0);
    if (fallback) return presentIfChanged(fallback);

    return 0;
  };

  // Nearest-palette-match: keyed by palette WA. Maps 24-bit RGB → index.
  // Cached so a StretchBlt of a bitmap doesn't recompute the same colors.
  const _palMatchCache = new Map();
  const _nearestPalIdx = (palWa, r, g, b) => {
    let c = _palMatchCache.get(palWa);
    if (!c) {
      const mem = ctx.getMemory();
      c = { map: new Map(), pal: new Uint8Array(mem, palWa, 1024).slice() };
      _palMatchCache.set(palWa, c);
    }
    const key = (r << 16) | (g << 8) | b;
    const hit = c.map.get(key);
    if (hit !== undefined) return hit;
    let best = 0, bestD = Infinity;
    const pal = c.pal;
    for (let i = 0; i < 256; i++) {
      const pi = i * 4;
      const dr = r - pal[pi], dg = g - pal[pi + 1], db = b - pal[pi + 2];
      const d = dr * dr + dg * dg + db * db;
      if (d < bestD) { bestD = d; best = i; if (d === 0) break; }
    }
    c.map.set(key, best);
    return best;
  };

  // Copy canvas (RGBA) → DIB in surface's native bpp. Mirrors _dibToSurfaceCanvas.
  const _surfaceCanvasToDib = (slot) => {
    const sc = _getSurfaceCanvas(slot);
    if (!sc || !sc.info.dibWa) return;
    const { w, h, bpp, pitch, dibWa } = sc.info;
    const mem = ctx.getMemory();
    const dib = new Uint8Array(mem, dibWa, pitch * h);
    const img = sc.ctx2d.getImageData(0, 0, w, h);
    const rgba = img.data;
    if (bpp === 32) {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = y * pitch + x * 4, si = (y * w + x) * 4;
          dib[di]     = rgba[si + 2];
          dib[di + 1] = rgba[si + 1];
          dib[di + 2] = rgba[si];
          dib[di + 3] = 0;
        }
      }
    } else if (bpp === 16) {
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = y * pitch + x * 2, si = (y * w + x) * 4;
          const r5 = (rgba[si] * 31 / 255 + 0.5) | 0;
          const g6 = (rgba[si + 1] * 63 / 255 + 0.5) | 0;
          const b5 = (rgba[si + 2] * 31 / 255 + 0.5) | 0;
          const px = (r5 << 11) | (g6 << 5) | b5;
          dib[di] = px & 0xFF;
          dib[di + 1] = (px >> 8) & 0xFF;
        }
      }
    }
    else if (bpp === 8) {
      const palWa = _getPrimaryPalWa();
      if (palWa) {
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const si = (y * w + x) * 4;
            dib[y * pitch + x] = _nearestPalIdx(palWa, rgba[si], rgba[si + 1], rgba[si + 2]);
          }
        }
      }
      // No palette yet → can't encode, drop write-back.
    }
    // 4bpp/1bpp: silent drop.
  };

  // Resolve the top-level hwnd that owns a given hwnd (for per-window canvas lookup)
  const _resolveTopHwnd = (hwnd) => {
    if (!ctx.renderer) return hwnd;
    const we = ctx.exports || (ctx.renderer.wasm && ctx.renderer.wasm.exports);
    if (we && we.wnd_top_level) {
      try {
        const top = we.wnd_top_level(hwnd) >>> 0;
        if (top) return top;
      } catch (_) {}
    }
    const win = ctx.renderer.windows[hwnd];
    if (!win) return hwnd;
    if (win.isChild && win.parentHwnd) return _resolveTopHwnd(win.parentHwnd);
    return hwnd;
  };

  // Get the canvas context + origin for a given DC handle.
  // Dual-path: _dcTable records (Phase B) take precedence; otherwise fall
  // through to the legacy hwnd+0x40000 / hwnd+0xC0000 decoder. Step 1 wires
  // the record path but no caller populates _dcTable yet — the legacy
  // branch still services every live hdc.
  const _getDrawTarget = (hdc, hwnd) => {
    const rec = _dcTable.get(hdc);
    if (rec) return _resolveDcRecord(rec, hdc, hwnd);
    return _legacyGetDrawTarget(hdc, hwnd);
  };

  // Resolve a DcRecord to { canvas, ctx, ox, oy, hwnd }. Mirrors the legacy
  // path but pulls hwnd/origin from the record, not from hdc arithmetic.
  // Surface and memory kinds reuse the same canvas-lookup helpers.
  const _resolveDcRecord = (rec, hdc, hwndIn) => {
    if (rec.kind === 'surface') {
      const sc = _getSurfaceCanvas(rec.surfaceSlot);
      if (!sc) return null;
      return { ctx: sc.ctx2d, ox: 0, oy: 0, hwnd: 0, canvas: sc.canvas };
    }
    if (rec.kind === 'mem') {
      const bmpH = rec.selectedBitmap;
      const bmp = bmpH ? _gdiObjects[bmpH] : null;
      if (bmp && bmp.type === 'bitmap') {
        _ensureBitmapCanvas(bmp);
        if (bmp.dibSection) _syncDibSection(bmp);
        if (bmp.canvas) {
          return { ctx: bmp.canvas.getContext('2d', { willReadFrequently: true }),
                   ox: (rec.vpOrgX | 0) - (rec.winOrgX | 0),
                   oy: (rec.vpOrgY | 0) - (rec.winOrgY | 0),
                   canvas: bmp.canvas };
        }
      }
      return null;
    }
    // window / whole / screen — back-canvas of top-level hwnd.
    if (!ctx.renderer) return null;
    const acd = ctx.renderer._activeChildDraw;
    if (acd && rec.hwnd === acd.hwnd) {
      return { ctx: acd.ctx, ox: acd.ox, oy: acd.oy, hwnd: acd.hwnd, canvas: acd.canvas };
    }
    const topHwnd = _resolveTopHwnd(rec.hwnd);
    const wc = ctx.renderer.getWindowCanvas(topHwnd);
    if (!wc) return null;
    const win = ctx.renderer.windows[rec.hwnd];
    if (win) win.clientPainted = true;
    ctx.renderer.scheduleRepaint();
    let ox = rec.ox | 0, oy = rec.oy | 0;
    const we = ctx.exports || (ctx.renderer.wasm && ctx.renderer.wasm.exports);
    if (we && we.wnd_window_screen_x && we.wnd_window_screen_y) {
      try {
        ox = (we.wnd_window_screen_x(rec.hwnd) | 0) - (we.wnd_window_screen_x(topHwnd) | 0);
        oy = (we.wnd_window_screen_y(rec.hwnd) | 0) - (we.wnd_window_screen_y(topHwnd) | 0);
        if (rec.kind === 'window' && we.wnd_client_screen_x && we.wnd_client_screen_y) {
          ox = (we.wnd_client_screen_x(rec.hwnd) | 0) - (we.wnd_window_screen_x(topHwnd) | 0);
          oy = (we.wnd_client_screen_y(rec.hwnd) | 0) - (we.wnd_window_screen_y(topHwnd) | 0);
        }
      } catch (_) {}
    }
    ox += (rec.vpOrgX | 0) - (rec.winOrgX | 0);
    oy += (rec.vpOrgY | 0) - (rec.winOrgY | 0);
    return { ctx: wc.ctx, ox, oy, hwnd: rec.hwnd, canvas: wc.canvas };
  };

  // Legacy: All window drawing goes into one full-window-sized back canvas
  // per window. GetWindowDC: (0,0)=window top-left. GetDC/BeginPaint:
  // (0,0)=client top-left. Memory DCs draw into their bitmap's canvas at (0,0).
  const _legacyGetDrawTarget = (hdc, hwnd) => {
    if (_isSurfaceDC(hdc)) {
      const sc = _getSurfaceCanvas(_surfaceSlotFromHDC(hdc));
      if (!sc) {
        if (_trace.has('dc')) console.log(`[dc] hdc=${_hex(hdc)} SURFACE_DC (no canvas for slot ${_surfaceSlotFromHDC(hdc)})`);
        return null;
      }
      if (_trace.has('dc')) console.log(`[dc] hdc=${_hex(hdc)} SURFACE_DC slot=${sc.info.slot} ${sc.w}x${sc.h} bpp=${sc.info.bpp}`);
      return { ctx: sc.ctx2d, ox: 0, oy: 0, hwnd: 0, canvas: sc.canvas };
    }
    if (_isWindowDC(hdc)) {
      if (!ctx.renderer) return null;
      const acd = ctx.renderer._activeChildDraw;
      if (acd && _hwndFromDC(hdc) === acd.hwnd) {
        return { ctx: acd.ctx, ox: acd.ox, oy: acd.oy, hwnd: acd.hwnd, canvas: acd.canvas };
      }
      const resolvedHwnd = _hwndFromDC(hdc) || hwnd;
      const we = ctx.exports || (ctx.renderer.wasm && ctx.renderer.wasm.exports);
      let h = resolvedHwnd;
      let topHwnd = (we && we.wnd_top_level && h) ? (we.wnd_top_level(h) >>> 0) : _resolveTopHwnd(h);
      // hwnd=0x10000 is the phantom desktop (GetDesktopWindow) — no window
      // record exists for it. Fall through to the top-level lookup so
      // desktop DC reads/writes land on the screensaver's main window.
      if (!h || (!ctx.renderer.windows[h] && !topHwnd)) {
        for (const k of Object.keys(ctx.renderer.windows)) {
          const w = ctx.renderer.windows[k];
          if (w && !w.isChild) { h = parseInt(k); break; }
        }
        topHwnd = _resolveTopHwnd(h);
      }
      const win = ctx.renderer.windows[h];
      if (win) win.clientPainted = true;
      ctx.renderer.scheduleRepaint();

      // Single back canvas per window, sized to full window
      const wc = ctx.renderer.getWindowCanvas(topHwnd);
      if (!wc) { if (_trace.has('dc')) console.log(`[dc] hdc=${_hex(hdc)} hwnd_in=${_hex(hwnd||0)} → hwnd=${_hex(h)} top=${_hex(topHwnd)} NO_CANVAS`); return null; }

      let ox = 0, oy = 0;
      if (we && we.wnd_window_screen_x && we.wnd_window_screen_y && topHwnd) {
        const topX = we.wnd_window_screen_x(topHwnd) | 0;
        const topY = we.wnd_window_screen_y(topHwnd) | 0;
        if (_isWholeWindowDC(hdc)) {
          ox = (we.wnd_window_screen_x(h) | 0) - topX;
          oy = (we.wnd_window_screen_y(h) | 0) - topY;
        } else if (we.wnd_client_screen_x && we.wnd_client_screen_y) {
          ox = (we.wnd_client_screen_x(h) | 0) - topX;
          oy = (we.wnd_client_screen_y(h) | 0) - topY;
        }
      } else if (!(_isWholeWindowDC(hdc) && h === topHwnd)) {
        const topWin = ctx.renderer.windows[topHwnd];
        if (topWin && topWin.clientRect) {
          ox = topWin.clientRect.x - topWin.x;
          oy = topWin.clientRect.y - topWin.y;
        }
      }
      const wdc = _getDcState(hdc);
      ox += (wdc.vpOrgX | 0) - (wdc.winOrgX | 0);
      oy += (wdc.vpOrgY | 0) - (wdc.winOrgY | 0);
      if (_trace.has('dc')) console.log(`[dc] hdc=${_hex(hdc)} hwnd_in=${_hex(hwnd||0)} → hwnd=${_hex(h)} top=${_hex(topHwnd)} ox=${ox} oy=${oy} canvas=${wc.canvas&&wc.canvas.width}x${wc.canvas&&wc.canvas.height}`);
      // TEMP cb.wine.treeDebug diagnostic (D-chrome round 2) — the D-chrome
      // round-1 report left the statusbar/toolbar's paint-time origin
      // unconfirmed: geometry lands correctly (ctrl_set_geom/host.js
      // fallback) but nothing visibly composited. Log the RESOLVED paint
      // target for just these two control classes so a run's console proves
      // (or disproves) that the draw lands inside the real canvas — narrow
      // filter keeps this from flooding every other window's paint traffic.
      if (globalThis._ccWineDbg && win && /msctls_statusbar32|ToolbarWindow32/i.test(win.className || '')) {
        console.log(`[wine-paintdc] cls=${win.className} hwnd=${_hex(h)} top=${_hex(topHwnd)} ox=${ox} oy=${oy} canvas=${wc.canvas && wc.canvas.width}x${wc.canvas && wc.canvas.height}`);
      }
      return { ctx: wc.ctx, ox, oy, hwnd: h, canvas: wc.canvas };
    }
    // Memory DC — find the selected bitmap's canvas
    const dc = _getDcState(hdc);
    const bmpH = dc.selectedBitmap;
    const bmp = bmpH ? _gdiObjects[bmpH] : null;
    if (bmp && bmp.type === 'bitmap') {
      _ensureBitmapCanvas(bmp);
      // DIB section: guest wrote pixels directly to mapped memory — resync before any read.
      if (bmp.dibSection) _syncDibSection(bmp);
      if (bmp.canvas) {
        return { ctx: bmp.canvas.getContext('2d', { willReadFrequently: true }), ox: (dc.vpOrgX | 0) - (dc.winOrgX | 0), oy: (dc.vpOrgY | 0) - (dc.winOrgY | 0), canvas: bmp.canvas };
      }
    }
    return null;
  };

  // ---- HRGN model: chain-of-Path2D (Approach A) -------------------------
  // HRGN = { branches, bbox, simpleRect?, rects? }
  //   branches: ClipChain[]; ClipChain = [{ path: Path2D, rule, polarity }]
  //   region = ⋃ branches, branches disjoint by construction
  //   simpleRect: only set for as-constructed rect rgns; cleared on first
  //               combine/exclude/intersect that mutates the rgn
  //   rects: legacy rect-list (for renderer.setWindowRgn / gdi_fill_rgn).
  //          Always at least the bbox; populated by builders + offset_rgn.
  const RGN_BRANCH_CAP = 16;
  const _traceRgn = (...a) => { if (_trace.has('rgn')) console.log('[rgn]', ...a); };

  function _rgnIsEmpty(r) {
    return !r || (r.bbox.r <= r.bbox.l) || (r.bbox.b <= r.bbox.t);
  }

  // Log Approach-B branch-explosion traps with full runtime context, then
  // throw a one-line summary so the WASM trap surfaces something useful too.
  function _crashApproachB(opName, info) {
    const hex = v => '0x' + ((v >>> 0)).toString(16);
    let eip = 0;
    try { eip = ctx.renderer?.wasm?.exports?.get_eip?.() >>> 0; } catch (_) {}
    const br = r => r ? `${r.branches.length}:[${r.bbox.l},${r.bbox.t},${r.bbox.r},${r.bbox.b}]` : '-';
    console.error('====================================');
    console.error('[rgn] Approach B required (not implemented)');
    console.error(`  op: CombineRgn(${opName})`);
    console.error(`  hdc: ${info.hdc != null ? hex(info.hdc) : '-'}`);
    console.error(`  src1: ${br(info.src1)}`);
    console.error(`  src2: ${br(info.src2)}`);
    console.error(`  result branches projected: ${info.projected} (cap=${RGN_BRANCH_CAP})`);
    console.error(`  EIP: ${hex(eip)}`);
    console.error(`  Hint: scratch canvas with 'destination-over' compositing,`);
    console.error(`        per-branch fill of bbox, then drawFn under each chain.`);
    console.error(`        See lib/host-imports.js _drawWithClip.`);
    console.error('====================================');
    throw new Error('Approach B required: ' + opName);
  }

  function _rectPath(l, t, r, b) {
    const p = new Path2D();
    p.rect(l, t, r - l, b - t);
    return p;
  }
  function _makeRectRgn(l, t, r, b) {
    if (r < l) { const x = l; l = r; r = x; }
    if (b < t) { const x = t; t = b; b = x; }
    const branch = [{ path: _rectPath(l, t, r, b), rule: 'nonzero', polarity: +1 }];
    return {
      type: 'region',
      branches: [branch],
      bbox: { l, t, r, b },
      simpleRect: { l, t, r, b },
      rects: [{ x: l, y: t, w: r - l, h: b - t }],
    };
  }
  function _makeEllipseRgn(l, t, r, b) {
    const p = new Path2D();
    const cx = (l + r) / 2, cy = (t + b) / 2;
    const rx = Math.abs((r - l) / 2), ry = Math.abs((b - t) / 2);
    p.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    p.closePath();
    const branch = [{ path: p, rule: 'nonzero', polarity: +1 }];
    return {
      type: 'region',
      branches: [branch],
      bbox: { l, t, r, b },
      simpleRect: null,
      rects: [{ x: l, y: t, w: r - l, h: b - t }],
    };
  }
  function _makePolygonRgn(points, fillMode) {
    // points: [{x,y}, ...]. fillMode: 1=ALTERNATE (evenodd), 2=WINDING (nonzero)
    const p = new Path2D();
    if (points.length === 0) {
      return _makeRectRgn(0, 0, 0, 0);
    }
    p.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) p.lineTo(points[i].x, points[i].y);
    p.closePath();
    let minx = points[0].x, miny = points[0].y, maxx = minx, maxy = miny;
    for (const pt of points) {
      if (pt.x < minx) minx = pt.x; if (pt.x > maxx) maxx = pt.x;
      if (pt.y < miny) miny = pt.y; if (pt.y > maxy) maxy = pt.y;
    }
    const branch = [{ path: p, rule: fillMode === 1 ? 'evenodd' : 'nonzero', polarity: +1 }];
    return {
      type: 'region',
      branches: [branch],
      bbox: { l: minx, t: miny, r: maxx, b: maxy },
      simpleRect: null,
      rects: [{ x: minx, y: miny, w: maxx - minx, h: maxy - miny }],
    };
  }
  function _cloneRgn(rgn) {
    return {
      type: 'region',
      branches: rgn.branches.map(ch => ch.map(e => ({ path: e.path, rule: e.rule, polarity: e.polarity }))),
      bbox: { ...rgn.bbox },
      simpleRect: rgn.simpleRect ? { ...rgn.simpleRect } : null,
      rects: rgn.rects ? rgn.rects.map(r => ({ ...r })) : [{ x: rgn.bbox.l, y: rgn.bbox.t, w: rgn.bbox.r - rgn.bbox.l, h: rgn.bbox.b - rgn.bbox.t }],
    };
  }
  function _bboxUnion(a, b) {
    return { l: Math.min(a.l, b.l), t: Math.min(a.t, b.t), r: Math.max(a.r, b.r), b: Math.max(a.b, b.b) };
  }
  function _bboxIntersect(a, b) {
    const l = Math.max(a.l, b.l), t = Math.max(a.t, b.t);
    const r = Math.min(a.r, b.r), bo = Math.min(a.b, b.b);
    if (r < l || bo < t) return { l: 0, t: 0, r: 0, b: 0 };
    return { l, t, r, b: bo };
  }
  // Subtract a single chain P from a single branch A: returns list of branches.
  // A \ P  =  A ∩ ¬P  =  A ∩ (⋃_i ¬p_i)  =  ⋃_i (A ∩ ¬p_i)
  // (each entry of P flipped to polarity=-1, intersected with A separately)
  function _subtractChainFromBranch(A, P) {
    const out = [];
    for (const e of P) {
      out.push([...A, { path: e.path, rule: e.rule, polarity: -e.polarity }]);
    }
    return out;
  }
  // Subtract list-of-chains B from a single branch A: returns list of branches.
  // A \ ⋃ B = A \ B[0] \ B[1] \ ... — apply iteratively.
  function _subtractBranchesFromBranch(A, Bs) {
    let acc = [A];
    for (const P of Bs) {
      const next = [];
      for (const a of acc) for (const r of _subtractChainFromBranch(a, P)) next.push(r);
      acc = next;
      if (acc.length > RGN_BRANCH_CAP * 4) {
        _crashApproachB('subtract', { projected: acc.length });
      }
    }
    return acc;
  }
  function _combineRgn(mode, A, B) {
    // mode: 1=AND, 2=OR, 3=XOR, 4=DIFF, 5=COPY
    if (mode === 5) return _cloneRgn(A);
    if (mode === 1) {
      // cross product
      const branches = [];
      for (const a of A.branches) for (const b of B.branches) branches.push([...a, ...b]);
      if (branches.length > RGN_BRANCH_CAP) {
        _crashApproachB('AND', { src1: A, src2: B, projected: branches.length });
      }
      const bbox = _bboxIntersect(A.bbox, B.bbox);
      return {
        type: 'region', branches, bbox, simpleRect: null,
        rects: [{ x: bbox.l, y: bbox.t, w: bbox.r - bbox.l, h: bbox.b - bbox.t }],
      };
    }
    if (mode === 4) {
      // A \ B = ⋃_a (a \ B.branches)
      const branches = [];
      for (const a of A.branches) for (const r of _subtractBranchesFromBranch(a, B.branches)) branches.push(r);
      if (branches.length > RGN_BRANCH_CAP) {
        _crashApproachB('DIFF', { src1: A, src2: B, projected: branches.length });
      }
      return {
        type: 'region', branches, bbox: { ...A.bbox }, simpleRect: null,
        rects: [{ x: A.bbox.l, y: A.bbox.t, w: A.bbox.r - A.bbox.l, h: A.bbox.b - A.bbox.t }],
      };
    }
    if (mode === 2) {
      // OR: A ⋃ (B \ A) — disjoint by subtracting prior
      const branches = A.branches.map(ch => ch.slice());
      for (const b of B.branches) {
        const subs = _subtractBranchesFromBranch(b, branches);
        for (const s of subs) branches.push(s);
        if (branches.length > RGN_BRANCH_CAP) {
          _crashApproachB('OR', { src1: A, src2: B, projected: branches.length });
        }
      }
      const bbox = _bboxUnion(A.bbox, B.bbox);
      return {
        type: 'region', branches, bbox, simpleRect: null,
        rects: [{ x: bbox.l, y: bbox.t, w: bbox.r - bbox.l, h: bbox.b - bbox.t }],
      };
    }
    if (mode === 3) {
      // XOR = OR(DIFF(A,B), DIFF(B,A))
      const aMinusB = _combineRgn(4, A, B);
      const bMinusA = _combineRgn(4, B, A);
      return _combineRgn(2, aMinusB, bMinusA);
    }
    return _cloneRgn(A);
  }

  // GDI logical → device (per-DC map mode / extents / origins).
  // MM_TWIPS (Comic Chat PageView): winExt=1440, vpExt=(96,-96) at 96 DPI.
  function _lpToDp(dc, x, y) {
    const wex = dc.winExtX || 1;
    const wey = dc.winExtY || 1;
    const vex = dc.vpExtX != null ? dc.vpExtX : 1;
    const vey = dc.vpExtY != null ? dc.vpExtY : 1;
    const wx = dc.winOrgX | 0;
    const wy = dc.winOrgY | 0;
    const vx = dc.vpOrgX | 0;
    const vy = dc.vpOrgY | 0;
    const dx = x - wx;
    const dy = y - wy;
    let ox = Math.round((dx * vex) / wex) + vx;
    let oy = Math.round((dy * vey) / wey) + vy;
    // SetScrollSizes(MM_TWIPS, CSize(1,1)): 1 twip → round(96/1440)=0, then
    // UpdateBars/OnDraw IDIV0 and SEH parks mid-paint. Non-zero logical delta
    // must stay non-zero in device space (sign follows the viewport extent).
    if (dx !== 0 && ox === vx) {
      ox = vx + (vex >= 0 ? (dx > 0 ? 1 : -1) : (dx > 0 ? -1 : 1));
    }
    if (dy !== 0 && oy === vy) {
      oy = vy + (vey >= 0 ? (dy > 0 ? 1 : -1) : (dy > 0 ? -1 : 1));
    }
    return { x: ox, y: oy };
  }
  // Map a logical LENGTH (pen width, not a point) to device units via the
  // DC's map-mode scale — no origin involved, just |vpExt/winExt|. Every
  // vector-stroke primitive (LineTo, Arc, Rectangle/Ellipse/Polygon outline,
  // PolyBezier(To), PolylineTo) used `dc.penWidth` directly as canvas
  // `lineWidth` (CSS px) with no scaling at all — correct under the default
  // MM_TEXT (winExt/vpExt both 1, ratio 1) but wrong under any other map
  // mode. Comic Chat's MM_TWIPS panels (winExt=1440, vpExt=96 @96dpi) create
  // pens with modest logical widths (e.g. 28 twips ≈ a ~2px outline) that
  // rendered as a literal 28 CSS-pixel-thick stroke — one 27-segment closed
  // balloon-outline PolyBezierTo painted almost the entire 153x153 panel
  // solid black, leaving only the masked avatar figure visible through the
  // gaps (gap G3: "backdrop renders as solid black except a narrow strip").
  function _lpLenToDp(dc, len) {
    const wex = dc.winExtX || 1;
    const vex = dc.vpExtX != null ? dc.vpExtX : 1;
    if (!wex || !vex) return Math.max(1, Math.abs(len));
    const scaled = Math.abs((len * vex) / wex);
    return Math.max(1, Math.round(scaled) || scaled || 1);
  }
  function _dpToLp(dc, x, y) {
    const wex = dc.winExtX || 1;
    const wey = dc.winExtY || 1;
    const vex = dc.vpExtX != null ? dc.vpExtX : 1;
    const vey = dc.vpExtY != null ? dc.vpExtY : 1;
    if (!vex || !vey) return { x, y };
    return {
      x: Math.round(((x - (dc.vpOrgX | 0)) * wex) / vex) + (dc.winOrgX | 0),
      y: Math.round(((y - (dc.vpOrgY | 0)) * wey) / vey) + (dc.winOrgY | 0),
    };
  }
  // Map a logical BitBlt/StretchBlt rect to positive device w/h.
  // Comic Chat panels use height=-unitHeight under MM_TWIPS (Y-up).
  function _logicalRectToDevice(hdc, x, y, w, h) {
    const dc = _getDcState(hdc);
    const p1 = _lpToDp(dc, x, y);
    const p2 = _lpToDp(dc, x + w, y + h);
    return {
      x: Math.min(p1.x, p2.x),
      y: Math.min(p1.y, p2.y),
      w: Math.abs(p2.x - p1.x),
      h: Math.abs(p2.y - p1.y),
      flipX: p2.x < p1.x,
      flipY: p2.y < p1.y,
    };
  }
  // Draw targets bake (vpOrg - winOrg) into ox/oy for MM_TEXT. After a full
  // LP→DP conversion, subtract that bake-in so `t.ox + x` stays correct.
  function _unbakeOrg(hdc, x, y) {
    const dc = _getDcState(hdc);
    return {
      x: x - ((dc.vpOrgX | 0) - (dc.winOrgX | 0)),
      y: y - ((dc.vpOrgY | 0) - (dc.winOrgY | 0)),
    };
  }
  // Logical POINT → target-relative device (for LineTo / Polygon / TextOut).
  function _mapPtLogical(hdc, x, y) {
    const p = _lpToDp(_getDcState(hdc), x, y);
    return _unbakeOrg(hdc, p.x, p.y);
  }
  // Logical LTRB → target-relative device x/y/w/h (FillRect / Rectangle / Ellipse).
  // MM_TWIPS Y-up panels pass bottom < top; _logicalRectToDevice abs the size.
  function _mapRectLogical(hdc, left, top, right, bottom) {
    const r = _logicalRectToDevice(hdc, left, top, right - left, bottom - top);
    const u = _unbakeOrg(hdc, r.x, r.y);
    return { x: u.x, y: u.y, w: r.w, h: r.h };
  }
  function _applyMapModeDefaults(dc, mode) {
    dc.mapMode = mode | 0;
    // MM_TEXT=1 — identity. MM_TWIPS=6 — twips, Y-up (LOGPIXELS=96).
    if (mode === 6) {
      dc.winExtX = 1440;
      dc.winExtY = 1440;
      dc.vpExtX = 96;
      dc.vpExtY = -96;
    } else if (mode === 1 || mode === 0) {
      dc.winExtX = 1;
      dc.winExtY = 1;
      dc.vpExtX = 1;
      dc.vpExtY = 1;
    } else if (mode === 4) {
      // MM_LOENGLISH — 0.01 inch, Y-up
      dc.winExtX = 100;
      dc.winExtY = 100;
      dc.vpExtX = 96;
      dc.vpExtY = -96;
    } else if (mode === 5) {
      // MM_HIENGLISH — 0.001 inch, Y-up
      dc.winExtX = 1000;
      dc.winExtY = 1000;
      dc.vpExtX = 96;
      dc.vpExtY = -96;
    } else if (mode === 2) {
      // MM_LOMETRIC — 0.1 mm, Y-up
      dc.winExtX = 254;
      dc.winExtY = 254;
      dc.vpExtX = 96;
      dc.vpExtY = -96;
    } else if (mode === 3) {
      // MM_HIMETRIC — 0.01 mm, Y-up
      dc.winExtX = 2540;
      dc.winExtY = 2540;
      dc.vpExtX = 96;
      dc.vpExtY = -96;
    }
    // MM_ISOTROPIC/ANISOTROPIC keep prior extents (Set*ExtEx fills them).
  }

  function _drawWithClip(hdc, drawFn) {
    const t = _getDrawTarget(hdc);
    if (!t) return false;
    const dc = _getDcState(hdc);
    const acd = ctx.renderer && ctx.renderer._activeChildDraw;
    // When drawing through _activeChildDraw (menu overlay, child control
    // composite), the dc's clipRgn was set for the window's back-canvas
    // coordinate system — applying it to a different target (e.g. the
    // full-screen dropdown overlay) mis-clips the output.
    const hwndForClip = (acd && _hwndFromDC(hdc) === acd.hwnd) ? 0 : _hwndFromDC(hdc);
    const rgn = (acd && _hwndFromDC(hdc) === acd.hwnd) ? null : (dc && dc.clipRgn);
    if (!rgn) {
      drawFn(t);
      return true;
    }
    const c = t.ctx;
    if (rgn.simpleRect) {
      const r = rgn.simpleRect;
      // TEMP cb.wine.treeDebug diagnostic (gap G4, emotion wheel clipping) —
      // a narrow simpleRect clip on a small (<=300px) draw target usually
      // means BeginPaint clipped to a STALE update rect (captured before the
      // window's final size landed) rather than the live client rect.
      if (globalThis._ccWineDbg && t.canvas && t.canvas.width <= 700
          && (r.r - r.l) < (t.canvas.width - t.ox) && hwndForClip) {
        if (!globalThis._ccClipRectN) globalThis._ccClipRectN = 0;
        if (globalThis._ccClipRectN++ < 100) {
          console.log('[wine-clip]', 'hwnd', (hwndForClip >>> 0).toString(16),
            'clip', r.l, r.t, r.r, r.b, 'ox/oy', t.ox, t.oy,
            'canvas', t.canvas.width, 'x', t.canvas.height);
        }
      }
      c.save();
      c.beginPath();
      c.rect(r.l + t.ox, r.t + t.oy, r.r - r.l, r.b - r.t);
      c.clip();
      try { drawFn(t); } finally { c.restore(); }
      return true;
    }
    // A clip region that keeps growing branches turns every blit into N full
    // draws (each with its own save/clip/putImageData) — that is how one
    // 100x93 SRCCOPY took 11 s in Comic Chat.
    if (globalThis._ccWineDbg && rgn.branches.length > 4) {
      if (!globalThis._ccClipWarn) globalThis._ccClipWarn = 0;
      if (globalThis._ccClipWarn++ < 12) {
        console.log('[wine-clipbranches]', rgn.branches.length,
          'chains', rgn.branches.map((b) => b.length).join('/'));
      }
    }
    for (const chain of rgn.branches) {
      c.save();
      try {
        c.translate(t.ox, t.oy);
        for (const { path, rule, polarity } of chain) {
          if (polarity > 0) {
            c.clip(path, rule);
          } else {
            const cw = t.canvas.width, ch = t.canvas.height;
            const notPath = new Path2D();
            notPath.rect(-t.ox, -t.oy, cw, ch);
            notPath.addPath(path);
            c.clip(notPath, 'evenodd');
          }
        }
        c.translate(-t.ox, -t.oy);
        drawFn(t);
      } finally { c.restore(); }
    }
    return true;
  }
  // Back-compat: some legacy callsites still use _applyClip(hdc, ctx). For
  // those, fall back to bbox clipping (loses precision but correct).
  const _applyClip = (hdc, c) => {
    const dc = _getDcState(hdc);
    const rgn = dc && dc.clipRgn;
    if (!rgn) return false;
    if (rgn.simpleRect) {
      c.save(); c.beginPath();
      const r = rgn.simpleRect;
      c.rect(r.l, r.t, r.r - r.l, r.b - r.t);
      c.clip();
      return true;
    }
    // Fallback: bbox-only (good enough for selectedBitmap path; full path uses _drawWithClip)
    c.save(); c.beginPath();
    const bb = rgn.bbox;
    c.rect(bb.l, bb.t, bb.r - bb.l, bb.b - bb.t);
    c.clip();
    return true;
  };

  // Rebuild bmp.pixels + bmp.canvas from the live guest DIB memory. Called on BitBlt/StretchBlt
  // source resolution so guest-side in-place pixel writes become visible to the renderer.
  // Skip when guest memory hasn't changed since last sync (sampled hash) — otherwise apps
  // that draw into a DIB section's DC via GDI would have their canvas wiped by the all-zero
  // guest buffer on every subsequent blit.
  const _syncDibSection = (bmp) => {
    if (!bmp || !bmp.dibSection) return;
    const { w, h, bpp, lpBitsWa, palette } = bmp;
    const mem = new Uint8Array(ctx.getMemory());
    const rowBytes = ((w * bpp + 31) >> 5) << 2; // DWORD-aligned
    const totalBytes = rowBytes * h;
    // Sparse hash: ~256 sample bytes spread across the buffer. Cheap enough per blit,
    // catches any meaningful pixel mutation from guest-side direct writes.
    let hash = 0 | 0;
    const step = Math.max(1, (totalBytes / 256) | 0);
    for (let off = 0; off < totalBytes; off += step) {
      hash = (Math.imul(hash, 31) + mem[lpBitsWa + off]) | 0;
    }
    if (bmp._syncedOnce && bmp._lastSyncHash === hash) return;
    bmp._syncedOnce = true;
    bmp._lastSyncHash = hash;
    const pixels = bmp.pixels || (bmp.pixels = new Uint8Array(w * h * 4));
    const bottomUp = bmp.bottomUp !== false;
    for (let y = 0; y < h; y++) {
      const srcY = bottomUp ? (h - 1 - y) : y;
      const rowBase = lpBitsWa + srcY * rowBytes;
      for (let x = 0; x < w; x++) {
        const di = (y * w + x) * 4;
        if (bpp === 8) {
          const idx = mem[rowBase + x];
          const c = palette && palette[idx];
          if (c) { pixels[di] = c[0]; pixels[di+1] = c[1]; pixels[di+2] = c[2]; }
          else { pixels[di] = pixels[di+1] = pixels[di+2] = idx; }
        } else if (bpp === 24) {
          const si = rowBase + x * 3;
          pixels[di] = mem[si+2]; pixels[di+1] = mem[si+1]; pixels[di+2] = mem[si];
        } else if (bpp === 32) {
          const si = rowBase + x * 4;
          pixels[di] = mem[si+2]; pixels[di+1] = mem[si+1]; pixels[di+2] = mem[si];
        } else if (bpp === 16) {
          const si = rowBase + x * 2;
          const v = mem[si] | (mem[si+1] << 8);
          // RGB565 assumed (most common for 16bpp DIB sections)
          pixels[di]   = ((v >> 11) & 0x1F) * 255 / 31 | 0;
          pixels[di+1] = ((v >> 5)  & 0x3F) * 255 / 63 | 0;
          pixels[di+2] = ( v        & 0x1F) * 255 / 31 | 0;
        } else if (bpp === 4) {
          const byte = mem[rowBase + (x >> 1)];
          const nib = (x & 1) ? (byte & 0xF) : ((byte >> 4) & 0xF);
          const c = palette && palette[nib];
          if (c) { pixels[di] = c[0]; pixels[di+1] = c[1]; pixels[di+2] = c[2]; }
        } else if (bpp === 1) {
          const byte = mem[rowBase + (x >> 3)];
          const bit = (byte >> (7 - (x & 7))) & 1;
          const c = palette && palette[bit];
          if (c) { pixels[di] = c[0]; pixels[di+1] = c[1]; pixels[di+2] = c[2]; }
          else { pixels[di] = pixels[di+1] = pixels[di+2] = bit ? 255 : 0; }
        }
        pixels[di+3] = 255;
      }
    }
    if (bmp.canvas) {
      const bc = bmp.canvas.getContext('2d', { willReadFrequently: true });
      const imgData = bc.createImageData(w, h);
      imgData.data.set(pixels);
      bc.putImageData(imgData, 0, 0);
    }
  };

  // putImageData that respects canvas clip (uses temp canvas + drawImage)
  const _clippedPut = (targetCtx, imgData, x, y) => {
    const tmp = _createOffscreen(imgData.width, imgData.height);
    if (tmp) {
      tmp.getContext('2d', { willReadFrequently: true }).putImageData(imgData, 0, 0);
      targetCtx.drawImage(tmp, x, y);
    } else {
      targetCtx.putImageData(imgData, x, y); // fallback
    }
  };

  // Clip canvas to exclude windows above the given hwnd, run fn, restore
  const _withZClip = (hwnd, fn) => {
    if (!ctx.renderer || !hwnd) return fn();
    const rects = ctx.renderer.getOccludingRects(hwnd);
    if (rects.length === 0) return fn();
    const c = ctx.renderer.ctx;
    c.save();
    c.beginPath();
    c.rect(0, 0, ctx.renderer.canvas.width, ctx.renderer.canvas.height);
    for (const r of rects) {
      c.rect(r.x + r.w, r.y, -r.w, r.h);
    }
    c.clip('evenodd');
    const result = fn();
    c.restore();
    return result;
  };

  // Returns the client origin for screen-space drawing (used by erase_background
  // and other functions that need screen coords for the display canvas).
  const _getClientOriginScreen = (hwnd) => {
    const r = ctx.renderer;
    if (!r) return { x: 0, y: 0 };
    const we = r.wasm && r.wasm.exports;
    if (we && we.wnd_client_screen_x && we.wnd_client_screen_y) {
      try { return { x: we.wnd_client_screen_x(hwnd) | 0, y: we.wnd_client_screen_y(hwnd) | 0 }; } catch (_) {}
    }
    const win = r.windows[hwnd];
    if (!win) return { x: 0, y: 0 };
    if (win.isChild && win.parentHwnd) {
      const parentOrigin = _getClientOriginScreen(win.parentHwnd);
      return { x: parentOrigin.x + win.x, y: parentOrigin.y + win.y };
    }
    let cy = win.y + 3;
    if ((win.style & 0x00C00000) === 0x00C00000) cy += 19;
    if (r._hasMenuBar(win)) cy += 18;
    return { x: win.x + 3, y: cy + 1 };
  };

  // For GDI drawing: top-level windows draw at (0,0) on their offscreen canvas.
  // Child windows offset by their position within the parent's client area.
  const _getClientOrigin = (hwnd) => {
    const r = ctx.renderer;
    if (!r) return { x: 0, y: 0 };
    const we = r.wasm && r.wasm.exports;
    if (we && we.wnd_client_screen_x && we.wnd_client_screen_y && we.wnd_window_screen_x && we.wnd_window_screen_y) {
      try {
        return {
          x: (we.wnd_client_screen_x(hwnd) | 0) - (we.wnd_window_screen_x(hwnd) | 0),
          y: (we.wnd_client_screen_y(hwnd) | 0) - (we.wnd_window_screen_y(hwnd) | 0),
        };
      } catch (_) {}
    }
    const win = r.windows[hwnd];
    if (!win) return { x: 0, y: 0 };
    if (win.isChild && win.parentHwnd) {
      return { x: win.x, y: win.y };
    }
    // Top-level: return chrome offset within the full-window back canvas
    if (win.clientRect) {
      return { x: win.clientRect.x - win.x, y: win.clientRect.y - win.y };
    }
    return { x: 0, y: 0 };
  };

  const _env = (typeof process !== 'undefined' && process.env) ? process.env : {};
  const host = {
    // --- Logging (override for tracing/UI) ---
    log: () => {},
    log_i32: (v) => {
      const u = v >>> 0;
      // Always surface SEH / exception breadcrumbs (Comic Chat OnDraw IDIV0).
      if (_env.DBG_INV
          || (u >= 0xE2170000 && u <= 0xE217FFFF)
          || (u & 0xFFFF0000) === 0xC0000000) {
        console.log('[LOG_I32]', '0x' + u.toString(16), v);
      }
    },
    log_api_exit: () => {},
    log_block: () => {},
    log_eip: () => {},

    // --- DirectX internal tracing hook (--trace-dx) ---
    // WAT calls this from Lock/Unlock/Blt/SetEntries/dx_present/Flip. Kept as
    // a no-op by default; replaced below if 'dx' is in the trace category set.
    dx_trace: () => {},

    // --- DDraw surface DC ↔ canvas sync (called from WAT GetDC/ReleaseDC) ---
    // dir: 0=DIB→canvas (seed canvas at GetDC), 1=canvas→DIB (commit at ReleaseDC).
    dx_surface_sync: (slot, dir) => {
      if (dir === 0) _dibToSurfaceCanvas(slot);
      else if (dir === 1) _surfaceCanvasToDib(slot);
    },

    // --- Crash/debug ---
    crash_unimplemented: (namePtr, esp, eip, ebp) => {
      const name = readStr(namePtr, 128);
      const hex = v => '0x' + (v >>> 0).toString(16).padStart(8, '0');
      console.error(`\n=== UNIMPLEMENTED API: ${name || '(null/ordinal)'} ===`);
      console.error(`  EIP: ${hex(eip)}  ESP: ${hex(esp)}  EBP: ${hex(ebp)}`);
      if (ctx.exports) {
        const e = ctx.exports;
        console.error(`  EAX: ${hex(e.get_eax())}  ECX: ${hex(e.get_ecx())}  EDX: ${hex(e.get_edx())}  EBX: ${hex(e.get_ebx())}`);
        console.error(`  ESI: ${hex(e.get_esi())}  EDI: ${hex(e.get_edi())}`);
        const imageBase = e.get_image_base();
        const g2w = addr => addr - imageBase + 0x12000;
        const dv = new DataView(e.memory.buffer);
        console.error('  Stack:');
        for (let i = 0; i < 16; i++) {
          const addr = esp + i * 4;
          const val = dv.getUint32(g2w(addr), true);
          console.error(`    [${hex(addr)}] = ${hex(val)}${i === 0 ? '  <- ret addr' : ''}`);
        }
      }
      console.error('  FATAL: implement this API');
      ctx.lastUnimplemented = name || `(ordinal@${hex(namePtr)})`;
    },

    // --- System ---
    get_screen_size: () => {
      const r = ctx.renderer;
      const w = r ? r.canvas.width : 640;
      const h = r ? r.canvas.height : 480;
      return (w & 0xFFFF) | ((h & 0xFFFF) << 16);
    },
    // Window property store for GetPropA/SetPropA
    show_find_dialog: (dlgHwnd, ownerHwnd, frGuestAddr) => {
      // Bare log only — the WAT side ($create_findreplace_dialog) drives
      // all renderer state via host_register_dialog_frame. The
      // [FindTextA] log line is the existing test gate's anchor.
      console.log(`[FindTextA] hwnd=0x${dlgHwnd.toString(16)} owner=0x${ownerHwnd.toString(16)} fr=0x${frGuestAddr.toString(16)}`);
      return dlgHwnd;
    },
    shell_about: (dlgHwnd, ownerHwnd, appPtr) => {
      console.log(`[ShellAbout] dlg=0x${dlgHwnd.toString(16)} owner=0x${ownerHwnd.toString(16)} "${readStr(appPtr)}"`);
      return 1;
    },
    shell_execute: (hwnd, opWa, fileWa, paramsWa, dirWa, nShow) => {
      const op = opWa ? readStr(opWa) : 'open';
      const file = fileWa ? readStr(fileWa) : '';
      const params = paramsWa ? readStr(paramsWa) : '';
      console.log(`[ShellExecute] hwnd=0x${hwnd.toString(16)} op="${op}" file="${file}" params="${params}"`);
      // Browser: try to open links in new tab
      if (typeof window !== 'undefined' && file.startsWith('http')) {
        window.open(file, '_blank');
        return 33;
      }
      return 33; // Success
    },
    // Open / Save dialog web hooks. Default impls are headless no-ops:
    // - has_dom() returns 0, so $create_open_dialog skips the upload/
    //   download buttons in test/render-png contexts.
    // - pick_file_upload / file_download are unreachable from headless
    //   tests but defined as no-ops for safety in case has_dom is overridden.
    // The browser host (host.js) overrides all three with real DOM impls.
    has_dom: () => 0,
    pick_file_upload: (dlgHwnd, destDirWa) => { /* headless no-op */ },
    file_download: (pathWa) => { /* headless no-op */ },

    // WAT-driven dialog frame registration. Called from $create_about_dialog
    // (and any future $create_xxx_dialog) — JS adds a renderer.windows[]
    // entry but does no Win32 logic. The dialog children come from
    // $ctrl_create_child and are walked via _drawWatChildren during paint.
    //
    //   kind bit 0 = isAboutDialog (modal block flag)
    //   kind bit 1 = isFindDialog
    //   kind bit 2 = isPopup (WS_POPUP — no caption/border chrome, drawn at win.x/win.y)
    register_dialog_frame: (dlgHwnd, ownerHwnd, titleWa, w, h, kind) => {
      const r = typeof ctx.renderer === 'function' ? ctx.renderer() : ctx.renderer;
      if (!r) return;
      const title = readStr(titleWa);
      const parentWin = r.windows[ownerHwnd];
      const px = parentWin ? parentWin.x : 0;
      const py = parentWin ? parentWin.y : 0;
      const isPopup = !!(kind & 4);
      r.windows[dlgHwnd] = {
        hwnd: dlgHwnd, style: isPopup ? 0x80000000 : 0x80C80000, title,
        x: px + 40, y: py + 40, w, h,
        visible: !isPopup, isChild: false, menu: null, controls: [],
        isDialog: !isPopup,
        isAboutDialog: !!(kind & 1),
        isFindDialog:  !!(kind & 2),
        isPopup,
        hasCaption: !isPopup,
        ownerHwnd, zOrder: r._nextZ + (isPopup ? 1000000 : 0),
        wasm: r.wasm, wasmMemory: r.wasmMemory,
      };
      r._nextZ++;
      // Populate clientRect so WAT can call host_erase_background right after
      // registration to fill the back-canvas with COLOR_BTNFACE.
      r._computeClientRect(r.windows[dlgHwnd]);
      r.invalidate(dlgHwnd);
    },
    message_box: (hWnd, textPtr, captionPtr, uType) => {
      const text = readStr(textPtr);
      const caption = readStr(captionPtr);
      console.log(`[MessageBox] "${caption}": "${text}"`);
      // VC++ CRT assert dialogs use Abort/Retry/Ignore — IDIGNORE=5. Returning
      // IDOK(1) aborts the debug heap path and soft-holds ExitProcess mid
      // Join/Say (HostBot Appear never loaded anna.avb). Prefer Ignore for
      // any assert-shaped box; OK for ordinary prompts.
      const assertish = /Debug Assertion Failed|Assertion failed|Microsoft Visual C\+\+ Debug/i.test(
        `${caption}\n${text}`,
      );
      const buttons = (uType >>> 0) & 0xf;
      if (assertish || buttons === 2 /* MB_ABORTRETRYIGNORE */) return 5;
      return 1;
    },
    exit: (code) => {
      console.log('[Exit] code=' + code);
      if (ctx.onExit) ctx.onExit(code);
    },
    message_beep: (uType) => {
      try {
        const audioCtx = ctx._voices._ensureCtx(22050);
        if (!audioCtx) return;
        if (audioCtx.state === 'suspended') {
          try { audioCtx.resume(); } catch (_) {}
        }
        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();
        const systemFreq = { 0x10: 200, 0x20: 300, 0x30: 400, 0x40: 600 };
        const freq = systemFreq[uType] || (360 + ((uType >>> 0) % 19) * 28);
        const now = audioCtx.currentTime;
        osc.frequency.value = freq;
        osc.type = 'square';
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(0.08, now + 0.008);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
        osc.connect(gain);
        gain.connect(_getAudioMaster(audioCtx));
        osc.start(now);
        osc.stop(now + 0.13);
      } catch (_) {}
    },
    play_sound: (wasmPtr, length) => {
      // Play WAV data from WASM memory using Web Audio API
      try {
        const audioCtx = ctx._voices._ensureCtx(22050);
        if (!audioCtx) return;
        ctx._audioCtx = audioCtx;
        if (audioCtx.state === 'suspended') {
          try { audioCtx.resume(); } catch (_) {}
        }
        // Copy WAV data from WASM memory
        const wavData = new Uint8Array(ctx.getMemory(), wasmPtr, length).slice();
        audioCtx.decodeAudioData(wavData.buffer).then(audioBuffer => {
          const source = audioCtx.createBufferSource();
          source.buffer = audioBuffer;
          source.connect(_getAudioMaster(audioCtx));
          source.start();
        }).catch(() => {});
      } catch (_) {}
    },
    mci_open: (deviceTypeOrWa, elementWa, flags) => _mciOpen(deviceTypeOrWa, elementWa, flags, false),
    mci_open_w: (deviceTypeOrWa, elementWa, flags) => _mciOpen(deviceTypeOrWa, elementWa, flags, true),
    mci_command: _mciCommand,
    mci_string: _mciStringCommand,
    midi_num_devs: () => 1,
    midi_out_open: (deviceId, callback, callbackInstance, flags) => {
      const devId = deviceId >>> 0;
      if (devId !== 0 && devId !== 0xFFFFFFFF) return 0;
      const handle = _midiOut.nextHandle++;
      _midiOut.devices.set(handle, {
        handle,
        deviceId: devId,
        callback: callback >>> 0,
        callbackInstance: callbackInstance >>> 0,
        flags: flags >>> 0,
        volume: _midiOut.defaultVolume >>> 0,
        program: new Array(16).fill(0),
        channelVolume: new Array(16).fill(127),
        active: new Map(),
        master: null,
      });
      return handle;
    },
    midi_out_close: (handle) => {
      const dev = _midiOut.devices.get(handle >>> 0);
      if (!dev) return 5; // MMSYSERR_INVALHANDLE
      _midiOutResetDevice(dev);
      _midiOut.devices.delete(handle >>> 0);
      return 0;
    },
    midi_out_short_msg: (handle, msg) => {
      const dev = _midiOut.devices.get(handle >>> 0);
      if (!dev) return 5; // MMSYSERR_INVALHANDLE
      const status = msg & 0xFF;
      const a = (msg >>> 8) & 0xFF;
      const b = (msg >>> 16) & 0xFF;
      const op = status & 0xF0;
      const ch = status & 0x0F;
      const raw = (op === 0xC0 || op === 0xD0) ? [status, a] : [status, a, b];
      if (op === 0x90) {
        if (_midiOutTinySend(dev, raw)) return 0;
        if (b) return _midiOutNoteOn(dev, ch, a, Math.min(127, b * (dev.channelVolume[ch] || 127) / 127));
        _midiOutStopNote(dev, ch + ':' + a);
        return 0;
      }
      if (op === 0x80) {
        if (_midiOutTinySend(dev, raw)) return 0;
        _midiOutStopNote(dev, ch + ':' + a);
        return 0;
      }
      if (op === 0xB0) {
        _midiOutTinySend(dev, raw);
        if (a === 7) dev.channelVolume[ch] = b;
        if (a === 120 || a === 123) {
          for (const key of Array.from(dev.active.keys())) {
            if (key.startsWith(ch + ':')) _midiOutStopNote(dev, key);
          }
        }
        return 0;
      }
      if (op === 0xC0) {
        _midiOutTinySend(dev, raw);
        dev.program[ch] = a;
        return 0;
      }
      if (op === 0xE0 || op === 0xD0 || op === 0xA0) {
        _midiOutTinySend(dev, raw);
        return 0;
      }
      return 0;
    },
    midi_out_reset: (handle) => _midiOutResetDevice(_midiOut.devices.get(handle >>> 0)),
    midi_out_get_volume: (handle, volumeWa) => {
      const dev = _midiOut.devices.get(handle >>> 0);
      if (!volumeWa) return 11; // MMSYSERR_INVALPARAM
      if (!dev && (handle >>> 0) !== 0 && (handle >>> 0) !== 0xFFFFFFFF) return 5; // MMSYSERR_INVALHANDLE
      new DataView(ctx.getMemory()).setUint32(volumeWa, (dev ? dev.volume : _midiOut.defaultVolume) >>> 0, true);
      return 0;
    },
    midi_out_set_volume: (handle, volume) => {
      const dev = _midiOut.devices.get(handle >>> 0);
      if (!dev && (handle >>> 0) !== 0 && (handle >>> 0) !== 0xFFFFFFFF) return 5; // MMSYSERR_INVALHANDLE
      if (!dev) {
        _midiOut.defaultVolume = volume >>> 0;
        for (const d of _midiOut.devices.values()) {
          d.volume = volume >>> 0;
          if (d.master && d.master.gain) d.master.gain.value = _midiMasterGain * _midiOutGainValue(d.volume);
        }
        return 0;
      }
      dev.volume = volume >>> 0;
      if (dev.master && dev.master.gain) dev.master.gain.value = _midiMasterGain * _midiOutGainValue(dev.volume);
      return 0;
    },
    get_ticks: () => Date.now() & 0x7FFFFFFF,
    yield: (reason) => {
      // Chunked $wnd_send_message calls this between nested $run slices so a
      // heavy PageView OnDraw doesn't starve the shell freeze watchdog.
      if ((reason | 0) === 0xF41E) {
        if (!globalThis._ccPaintChunks) globalThis._ccPaintChunks = 0;
        globalThis._ccPaintChunks++;
        const afterDib = globalThis._ccAfterDib && (Date.now() - globalThis._ccAfterDib < 60000);
        const cap = (globalThis._ccPaintChunkCap | 0);
        const base = (globalThis._ccPaintChunkBase | 0);
        // Guest-main arms a low cap around post-SAY sync WM_PAINT so a
        // soft-hold spin near the park thunk cannot freeze the shell.
        if (cap > 0 && (globalThis._ccPaintChunks - base) >= cap) {
          try {
            const park = ctx.exports?.get_exit_park_thunk?.() >>> 0;
            if (park && ctx.exports?.set_eip) {
              ctx.exports.set_eip(park);
              if (!globalThis._ccPaintCapLogged) {
                globalThis._ccPaintCapLogged = 1;
                console.log('[wine-paint-chunk] CAP', cap, '→ park', park.toString(16));
              }
            }
          } catch { /* */ }
        }
        // EIP histogram over chunk beats (cb.wine.treeDebug): a nested
        // wndproc that never returns shows up as one address dominating.
        if (globalThis._ccEipHist) {
          let e2 = 0;
          try { e2 = ctx.exports?.get_eip?.() >>> 0; } catch { /* */ }
          const k = e2.toString(16);
          globalThis._ccEipHist.set(k, (globalThis._ccEipHist.get(k) || 0) + 1);
          if (globalThis._ccPaintChunks % 5000 === 0) {
            console.log('[wine-eiphist]', globalThis._ccPaintChunks, JSON.stringify(
              [...globalThis._ccEipHist.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)));
            globalThis._ccEipHist = new Map();
          }
        }
        if (
          globalThis._ccPaintChunks === 1 ||
          globalThis._ccPaintChunks % 500 === 0 ||
          (afterDib && (globalThis._ccPostDibYields || 0) < 40)
        ) {
          if (afterDib) globalThis._ccPostDibYields = (globalThis._ccPostDibYields || 0) + 1;
          let eip = 0;
          try { eip = ctx.exports?.get_eip?.() >>> 0; } catch { /* */ }
          console.log(
            '[wine-paint-chunk]',
            globalThis._ccPaintChunks,
            'eip',
            eip.toString(16),
            afterDib ? 'post-dib' : '',
          );
        }
      }
      if (typeof ctx.onYield === "function") {
        try {
          ctx.onYield(reason | 0);
        } catch {
          /* */
        }
      }
    },

    // ---- Unified voice audio bridge ----
    // Both waveOut (stream submit) and DSOUND (snapshot/loop) sit on top of a
    // single VoiceManager. Each voice = one mixer slot with format + gain/pan/rate
    // + connection to the shared AudioContext destination.
    //   wave_out_*       → voice in STREAM mode (queued one-shots, no random write)
    //   IDirectSoundBuffer_* → voice in SNAPSHOT mode (Play() captures the guest
    //                          ring at that moment, optionally looped)
    // Streaming-music DSOUND (write-during-play) isn't supported yet — would need
    // a real AudioWorklet ring; no current test binary exercises it.
    voice_open: (sampleRate, channels, bitsPerSample) => {
      return ctx._voices.open(sampleRate, channels, bitsPerSample);
    },
    voice_write_stream: (id, pcmDataWA, byteLength) => {
      ctx._voices.writeStream(id, pcmDataWA, byteLength);
      return 0;
    },
    voice_play_ring: (id, pcmDataWA, byteLength, startOffset, loop) => {
      ctx._voices.playRing(id, pcmDataWA, byteLength, startOffset, loop);
      return 0;
    },
    voice_stop: (id) => { ctx._voices.stop(id); return 0; },
    voice_close: (id) => { ctx._voices.close(id); return 0; },
    voice_get_pos: (id) => ctx._voices.getPos(id),
    voice_set_volume_linear: (id, vol_0_65535) => {
      ctx._voices.setGain(id, Math.max(0, Math.min(1, vol_0_65535 / 65535)));
    },
    voice_set_volume_db: (id, centibels) => {
      // DSOUND attenuation: 0 = full, -10000 = silent. Linear = 10^(cB/2000).
      const cB = Math.max(-10000, Math.min(0, centibels | 0));
      ctx._voices.setGain(id, Math.pow(10, cB / 2000));
    },
    voice_set_pan: (id, centibels) => {
      // DSOUND pan: -10000 = full left, +10000 = full right. Linear in [-1, 1].
      const cB = Math.max(-10000, Math.min(10000, centibels | 0));
      ctx._voices.setPan(id, cB / 10000);
    },
    voice_set_freq: (id, hz) => { ctx._voices.setFreq(id, hz | 0); },

    // ---- waveOut compatibility shims (wrap a single STREAM voice) ----
    wave_out_open: (sampleRate, channels, bitsPerSample, callbackType) => {
      const id = ctx._voices.open(sampleRate, channels, bitsPerSample);
      console.log(`[waveOut] open: ${sampleRate}Hz ${channels}ch ${bitsPerSample}bit -> voice#${id}`);
      // Capture format for an optional WAV-header finalize at exit.
      ctx._audioOutFormat = { rate: sampleRate, ch: channels, bits: bitsPerSample };
      return id;
    },
    wave_out_write: (handle, pcmDataWA, byteLength) => {
      ctx._voices.writeStream(handle, pcmDataWA, byteLength);
      // Optional raw PCM dump for offline test inspection
      if (ctx._audioOutFd !== undefined) {
        try {
          const buf = Buffer.from(ctx.getMemory(), pcmDataWA, byteLength);
          require('fs').writeSync(ctx._audioOutFd, buf);
          ctx._audioOutBytes = (ctx._audioOutBytes || 0) + byteLength;
        } catch (_) {}
      }
      return 0;
    },
    wave_out_close: (handle) => {
      console.log(`[waveOut] close voice#${handle}`);
      ctx._voices.close(handle);
      return 0;
    },
    wave_out_get_pos: (handle) => ctx._voices.getPos(handle),
    wave_out_set_volume: (handle, volume) => {
      ctx._voices.setGain(handle, Math.max(0, Math.min(1, volume / 65535)));
    },

    resolve_ordinal: (dllNameWA, ordinal) => {
      const dllName = readStr(dllNameWA).toUpperCase();
      const key = dllName + '#' + ordinal;
      // Shell32 ordinal exports (undocumented Win9x APIs)
      const ORDINAL_MAP = {
        'SHELL32.DLL#2': 'SHChangeNotifyRegister',
        'SHELL32.DLL#4': 'SHChangeNotifyDeregister',
        'SHELL32.DLL#60': 'ExitWindowsDialog',
        'SHELL32.DLL#61': 'RunFileDlg',
        'SHELL32.DLL#62': 'PickIconDlg',
        'SHELL32.DLL#63': 'GetFileNameFromBrowse',
        'SHELL32.DLL#71': 'IsLFNDriveA',
        'SHELL32.DLL#152': 'SHGetSpecialFolderLocation',
        'SHELL32.DLL#165': 'SHGetPathFromIDListA',
        'SHELL32.DLL#167': 'SHBrowseForFolderA',
        'SHELL32.DLL#181': 'RegisterShellHook',
        'SHELL32.DLL#184': 'ArrangeWindows',
        'SHELL32.DLL#232': 'SHFileOperationA',
        'SHELL32.DLL#640': 'NTSHChangeNotifyRegister',
        // COMCTL32 ordinal exports (named ones have low ordinals)
        'COMCTL32.DLL#2': 'MenuHelp',
        'COMCTL32.DLL#3': 'ShowHideMenuCtl',
        'COMCTL32.DLL#4': 'GetEffectiveClientRect',
        'COMCTL32.DLL#5': 'DrawStatusTextA',
        'COMCTL32.DLL#6': 'CreateStatusWindowA',
        'COMCTL32.DLL#7': 'CreateToolbar',
        'COMCTL32.DLL#8': 'CreateMappedBitmap',
        'COMCTL32.DLL#17': 'InitCommonControls',
        // COMCTL32 internal heap (ordinal-only)
        'COMCTL32.DLL#71': 'Comctl32_Alloc',
        'COMCTL32.DLL#72': 'Comctl32_ReAlloc',
        'COMCTL32.DLL#73': 'Comctl32_Free',
        'COMCTL32.DLL#74': 'Comctl32_GetSize',
        // COMCTL32 DSA/DPA utility (ordinal-only)
        'COMCTL32.DLL#320': 'DSA_Create',
        'COMCTL32.DLL#321': 'DSA_Destroy',
        'COMCTL32.DLL#322': 'DSA_GetItem',
        'COMCTL32.DLL#323': 'DSA_GetItemPtr',
        'COMCTL32.DLL#324': 'DSA_InsertItem',
        'COMCTL32.DLL#326': 'DSA_DeleteItem',
        'COMCTL32.DLL#328': 'DPA_Create',
        'COMCTL32.DLL#329': 'DPA_Destroy',
        'COMCTL32.DLL#332': 'DPA_GetPtr',
        'COMCTL32.DLL#334': 'DPA_InsertPtr',
        'COMCTL32.DLL#336': 'DPA_DeletePtr',
        'COMCTL32.DLL#337': 'DPA_DeleteAllPtrs',
        // COMCTL32 string utilities (ordinal-only, later in shlwapi)
        'COMCTL32.DLL#350': 'StrChrA',
        'COMCTL32.DLL#357': 'StrToIntA',
        // Named exports at higher ordinals
        'COMCTL32.DLL#84': 'InitCommonControlsEx',
        // WSOCK32 ordinal exports
        'WSOCK32.DLL#1': 'accept',
        'WSOCK32.DLL#2': 'bind',
        'WSOCK32.DLL#3': 'closesocket',
        'WSOCK32.DLL#4': 'connect',
        'WSOCK32.DLL#5': 'getpeername',
        'WSOCK32.DLL#6': 'getsockname',
        'WSOCK32.DLL#7': 'getsockopt',
        'WSOCK32.DLL#8': 'htonl',
        'WSOCK32.DLL#9': 'htons',
        'WSOCK32.DLL#10': 'inet_addr',
        'WSOCK32.DLL#11': 'inet_ntoa',
        'WSOCK32.DLL#12': 'ioctlsocket',
        'WSOCK32.DLL#13': 'listen',
        'WSOCK32.DLL#14': 'ntohl',
        'WSOCK32.DLL#15': 'ntohs',
        'WSOCK32.DLL#16': 'recv',
        'WSOCK32.DLL#17': 'recvfrom',
        'WSOCK32.DLL#18': 'select',
        'WSOCK32.DLL#19': 'send',
        'WSOCK32.DLL#20': 'sendto',
        'WSOCK32.DLL#21': 'setsockopt',
        'WSOCK32.DLL#22': 'shutdown',
        'WSOCK32.DLL#23': 'socket',
        // Comic Chat links WSOCK32 entirely by ordinal (no names in IAT).
        'WSOCK32.DLL#51': 'gethostbyaddr',
        'WSOCK32.DLL#52': 'gethostbyname',
        'WSOCK32.DLL#57': 'gethostname',
        'WSOCK32.DLL#101': 'WSAAsyncSelect',
        'WSOCK32.DLL#111': 'WSAGetLastError',
        'WSOCK32.DLL#112': 'WSASetLastError',
        'WSOCK32.DLL#115': 'WSAStartup',
        'WSOCK32.DLL#116': 'WSACleanup',
        // OLEAUT32 — BSTR and variant management (official MSDN ordinals)
        'OLEAUT32.DLL#2': 'SysAllocString',
        'OLEAUT32.DLL#4': 'SysAllocStringLen',
        'OLEAUT32.DLL#6': 'SysFreeString',
        'OLEAUT32.DLL#7': 'SysStringLen',
        'OLEAUT32.DLL#9': 'VariantClear',
        'OLEAUT32.DLL#150': 'LoadTypeLib',
        // DirectSound ordinal exports
        'DSOUND.DLL#1': 'DirectSoundCreate',
        // DirectPlay (DPLAYX) — stubs that report "not available" so apps
        // fall back to single-player. Out of scope per directx.md.
        'DPLAYX.DLL#1': 'DirectPlayCreate',
        'DPLAYX.DLL#2': 'DirectPlayEnumerate',
        'DPLAYX.DLL#3': 'DirectPlayEnumerateA',
        'DPLAYX.DLL#4': 'DirectPlayLobbyCreateA',
      };
      const name = ORDINAL_MAP[key];
      if (!name) {
        console.log(`  [ordinal] ${dllName}#${ordinal} -> unknown`);
        return -1;
      }
      // Look up API ID by name hash (FNV-1a)
      const apiTable = ctx.apiTable;
      if (apiTable) {
        const entry = apiTable.find(e => e.name === name);
        if (entry) {
          if (ctx.verbose) console.log(`  [ordinal] ${dllName}#${ordinal} -> ${name} (API #${entry.id})`);
          return entry.id;
        }
      }
      // Winsock soft-stubs live only in $winsock_soft_stub (GetProcAddress /
      // handle_fallback path) — not in api_table. Return 0xFFFF so IAT ordinal
      // thunks (Comic Chat) dispatch like PuTTY's GPA soft-stubs.
      // Comic Chat also hits getsockopt/sendto/recvfrom/gethostname/
      // WSASetLastError/gethostbyaddr by ordinal after Connect OK.
      const WSOCK_SOFT = new Set([
        'WSAAsyncSelect', 'WSAEventSelect', 'WSAEnumNetworkEvents', 'WSAIoctl',
        'bind', 'listen', 'accept', 'shutdown', 'getservbyname',
        'getpeername', 'getsockname', 'htonl', 'ntohl', 'ntohs', 'inet_ntoa',
        'getsockopt', 'sendto', 'recvfrom', 'gethostname', 'WSASetLastError',
        'gethostbyaddr',
      ]);
      if (WSOCK_SOFT.has(name)) {
        console.log(`  [ordinal] ${dllName}#${ordinal} -> ${name} (soft-stub)`);
        return 0xFFFF;
      }
      console.log(`  [ordinal] ${dllName}#${ordinal} -> ${name} (no handler)`);
      return -1;
    },

    read_file: (pathWA, bufWA, maxLen) => {
      const path = readStr(pathWA);
      if (ctx.readFile) {
        const data = ctx.readFile(path);
        if (data && data.length > 0) {
          const len = Math.min(data.length, maxLen);
          new Uint8Array(ctx.getMemory(), bufWA, len).set(data.subarray ? data.subarray(0, len) : data.slice(0, len));
          return len;
        }
      }
      return 0;
    },

    // --- Help system imports ---
    help_open: (pathWA) => {
      // Return cached parser's topic count if already loaded
      if (ctx._helpParser) return ctx._helpParser.topics.length;
      const filePath = readStr(pathWA);
      const HlpParserClass = (typeof HlpParser !== 'undefined') ? HlpParser
        : (typeof require !== 'undefined' ? require('./hlp-parser').HlpParser : null);
      if (!HlpParserClass) return 0;
      // Try sync readFile (works in Node; browser returns null for HLP)
      if (ctx.readFile) {
        const data = ctx.readFile(filePath);
        if (data && data.length > 0) {
          try {
            const parser = new HlpParserClass(data);
            if (parser.parse()) {
              ctx._helpParser = parser;
              return parser.topics.length;
            }
          } catch (e) { return 0; }
        }
      }
      // No sync data — store path for async fetch, return -1 to signal yield
      ctx._helpPendingPath = filePath;
      return -1;
    },
    help_get_topic: (index, destWA, maxLen) => {
      const parser = ctx._helpParser;
      if (!parser) return 0;
      let text;
      if (index === 0) {
        // Contents page: title + numbered list of topics
        let lines = parser.helpTitle || 'Help Topics';
        lines += '\n';
        for (let i = 0; i < parser.topics.length; i++) {
          lines += '\n' + (i + 1) + '. ' + (parser.topics[i].title || '(untitled)');
        }
        text = lines;
      } else if (index > 0 && index <= parser.topics.length) {
        const topic = parser.topics[index - 1];
        text = (topic.title ? topic.title + '\n\n' : '') + topic.text;
      } else {
        return 0;
      }
      const enc = new TextEncoder();
      const encoded = enc.encode(text);
      const len = Math.min(encoded.length, maxLen);
      new Uint8Array(ctx.getMemory(), destWA, len).set(encoded.subarray(0, len));
      new Uint8Array(ctx.getMemory())[destWA + len] = 0; // NUL-terminate
      return len;
    },
    help_get_title: (destWA, maxLen) => {
      const parser = ctx._helpParser;
      if (!parser || !parser.helpTitle) return 0;
      const enc = new TextEncoder();
      const encoded = enc.encode(parser.helpTitle);
      const len = Math.min(encoded.length, maxLen);
      new Uint8Array(ctx.getMemory(), destWA, len).set(encoded.subarray(0, len));
      new Uint8Array(ctx.getMemory())[destWA + len] = 0;
      return len;
    },

    // --- Drawing ---
    draw_rect: (x, y, w, h, color) => {
      if (!ctx.renderer) return;
      const c = ctx.renderer.ctx;
      c.fillStyle = '#' + (color >>> 0).toString(16).padStart(6, '0');
      c.fillRect(x, y, w, h);
    },
    draw_text: (x, y, textPtr, textLen, color) => {
      if (!ctx.renderer) return;
      // Guest memory is SharedArrayBuffer — TextDecoder needs a copy, not a view.
      const bytes = new Uint8Array(ctx.getMemory()).slice(textPtr, textPtr + textLen);
      const text = new TextDecoder().decode(bytes);
      const c = ctx.renderer.ctx;
      c.fillStyle = '#' + (color >>> 0).toString(16).padStart(6, '0');
      c.font = ctx.renderer.font;
      c.textAlign = 'left';
      c.textBaseline = 'top';
      c.fillText(text, x, y);
    },

    // --- Window management ---
    set_parent: (hwnd, newParent) => {
      const r = ctx.renderer;
      if (!r) return;
      const win = r.windows[hwnd];
      if (!win) return;
      win.parentHwnd = newParent || 0;
      win.isChild = !!(newParent && r.windows[newParent]);
    },
    create_window: (hwnd, style, x, y, cx, cy, titlePtr, menuId) => {
      const title = readStr(titlePtr);
      console.log(`[CreateWindow] hwnd=0x${hwnd.toString(16)} title="${title}" menu=${menuId}`);
      if (ctx.renderer) ctx.renderer.createWindow(hwnd, style, x, y, cx, cy, title, menuId);
      return hwnd;
    },
    sys_command: (hwnd, sc) => {
      // WAT DefWindowProcA routes SC_MINIMIZE/SC_MAXIMIZE/SC_RESTORE here
      // so renderer-side window state stays in sync with the guest.
      const r = ctx.renderer;
      if (!r) return;
      const win = r.windows[hwnd];
      if (!win) return;
      if (sc === 0xF020) { // SC_MINIMIZE
        win.visible = false;
        win._minimized = true;
      } else if (sc === 0xF030) { // SC_MAXIMIZE
        if (!win._maximized) {
          const validRestore =
            Number.isFinite(win.x) && Number.isFinite(win.y) &&
            Number.isFinite(win.w) && Number.isFinite(win.h) &&
            win.w > 0 && win.h > 0 &&
            win.x > -1000000 && win.y > -1000000;
          win._restoreRect = validRestore
            ? { x: win.x, y: win.y, w: win.w, h: win.h }
            : {
                x: 20,
                y: 20,
                w: Math.min(640, Math.max(160, r.canvas.width - 40)),
                h: Math.min(480, Math.max(120, r.canvas.height - 40)),
              };
          win.x = 0; win.y = 0;
          win.w = r.canvas.width;
          win.h = r.canvas.height;
          win._maximized = true;
        }
      } else if (sc === 0xF120) { // SC_RESTORE
        if (win._maximized && win._restoreRect) {
          win.x = win._restoreRect.x;
          win.y = win._restoreRect.y;
          win.w = win._restoreRect.w;
          win.h = win._restoreRect.h;
          win._maximized = false;
        }
        if (win._minimized) {
          win.visible = true;
          win._minimized = false;
        }
      }
      if (typeof r._computeClientRect === 'function') r._computeClientRect(win);
      if (r.invalidate) r.invalidate(hwnd);
      if (r.repaint) r.repaint();
    },
    show_window: (hwnd, cmd) => {
      console.log(`[ShowWindow] hwnd=0x${hwnd.toString(16)} cmd=${cmd}`);
      if (ctx.renderer) ctx.renderer.showWindow(hwnd, cmd);
      const win = ctx.renderer && ctx.renderer.windows[hwnd];
      if (win && win.clientRect) {
        const packed = (win.clientRect.w & 0xFFFF) | ((win.clientRect.h & 0xFFFF) << 16);
        return packed;
      }
      return 0;
    },
    dialog_loaded: (hwnd, parentHwnd) => {
      // WAT's $dlg_load has parsed the RT_DIALOG template into WND_DLG_RECORDS
      // and CONTROL_TABLE. The renderer reads all state from WAT exports —
      // there is no JS-side template parser left.
      if (ctx.renderer) ctx.renderer.createDialog(hwnd, parentHwnd);
    },
    load_icon: (hInstance, resourceId) => {
      return 0x50000 | (resourceId & 0xFFFF);
    },
    load_cursor: (hInstance, resourceId) => {
      return 0x60000 | (resourceId & 0xFFFF);
    },
    set_cursor: (hcur) => {
      const canvas = ctx.renderer && ctx.renderer.canvas;
      if (!canvas || !canvas.style) return;
      const idc = hcur & 0xFFFF;
      let css;
      switch (idc) {
        case 0x7F00: css = 'default'; break;      // IDC_ARROW
        case 0x7F01: css = 'text'; break;         // IDC_IBEAM
        case 0x7F02: css = 'wait'; break;         // IDC_WAIT
        case 0x7F03: css = 'crosshair'; break;    // IDC_CROSS
        case 0x7F04: css = 'crosshair'; break;    // IDC_UPARROW → no good CSS match
        case 0x7F82: css = 'nwse-resize'; break;  // IDC_SIZENWSE
        case 0x7F83: css = 'nesw-resize'; break;  // IDC_SIZENESW
        case 0x7F84: css = 'ew-resize'; break;    // IDC_SIZEWE
        case 0x7F85: css = 'ns-resize'; break;    // IDC_SIZENS
        case 0x7F86: css = 'move'; break;         // IDC_SIZEALL
        case 0x7F88: css = 'not-allowed'; break;  // IDC_NO
        case 0x7F89: css = 'pointer'; break;      // IDC_HAND
        case 0x7F8A: css = 'progress'; break;     // IDC_APPSTARTING
        case 0x7F8B: css = 'help'; break;         // IDC_HELP
        default:     css = 'default'; break;
      }
      if (canvas.style.cursor !== css) canvas.style.cursor = css;
    },
    send_ctrl_msg: (ctrlHwnd, msg, wParam, lParam) => {
      // Progress bar / richedit-style messages to a child control. WAT
      // CONTROL_TABLE and the renderer's GDI paint path are the source of
      // truth; this host import is a no-op stub kept so WAT's call site
      // doesn't trap.
    },
    richedit_stream: (ctrlHwnd, textPtr) => {
      let text = readStr(textPtr, 65536);
      // Strip RTF if it starts with '{'
      if (text.startsWith('{\\rtf')) {
        text = text.replace(/\{[^{}]*\}/g, '').replace(/\\[a-z]+\d* ?/g, '').replace(/[{}]/g, '').trim();
      }
      console.log(`[RichEdit] hwnd=0x${ctrlHwnd.toString(16)} text=${text.length} chars`);
    },
    set_window_text: (hwnd, textPtr) => {
      const text = readStr(textPtr);
      if (!ctx._windowText) ctx._windowText = new Map();
      ctx._windowText.set(hwnd, text);
      if (ctx.renderer) ctx.renderer.setWindowText(hwnd, text);
    },
    set_window_class: (hwnd, classPtr) => {
      if (ctx.renderer) ctx.renderer.setWindowClass(hwnd, readStr(classPtr));
    },
    get_window_text: (hwnd, bufWA, maxLen) => {
      if (!ctx._windowText) return 0;
      const text = ctx._windowText.get(hwnd) || '';
      const bytes = new Uint8Array(ctx.getMemory());
      const len = Math.min(text.length, maxLen - 1);
      for (let i = 0; i < len; i++) bytes[bufWA + i] = text.charCodeAt(i) & 0xFF;
      bytes[bufWA + len] = 0;
      return len;
    },
    get_window_text_length: (hwnd) => {
      if (!ctx._windowText) return 0;
      const text = ctx._windowText.get(hwnd) || '';
      return text.length;
    },
    invalidate: (hwnd) => {
      if (_env.DBG_INV) console.log('[INVALIDATE] hwnd=0x' + hwnd.toString(16));
      if (ctx.renderer) ctx.renderer.invalidate(hwnd);
    },
    get_window_client_size: (hwnd) => {
      if (!ctx.renderer) return (640 & 0xFFFF) | (480 << 16);
      const win = ctx.renderer.windows[hwnd];
      if (!win) return (640 & 0xFFFF) | (480 << 16);
      // Prefer WAT get_client_rect_wh (authoritative after NCCALCSIZE). This
      // matters for child controls with non-client borders such as Solitaire's
      // status child.
      const e = ctx.exports || (ctx.renderer.wasm && ctx.renderer.wasm.exports);
      if (e && e.get_client_rect_wh) {
        const packed = e.get_client_rect_wh(hwnd) | 0;
        if (packed) return packed;
      }
      const cr = win.clientRect;
      if (cr) return (cr.w & 0xFFFF) | (cr.h << 16);
      if (win.isChild) {
        return (win.w & 0xFFFF) | (win.h << 16);
      }
      return (win.w & 0xFFFF) | (win.h << 16);
    },
    // Caption active bit for DefWindowProc WM_NCPAINT. Default: frontmost
    // visible top-level by zOrder. pc's worker overrides this to also gate
    // on host-app focus (another pc window active → all captions inactive).
    is_window_active: (hwnd) => {
      const r = ctx.renderer;
      if (!r || !r.windows) return 1;
      let top = hwnd >>> 0;
      const self = r.windows[top];
      if (self && self.isChild && self.parentHwnd) {
        // Walk to top-level via parent chain (cheap; depth is tiny).
        let cur = self;
        let guard = 0;
        while (cur && cur.isChild && cur.parentHwnd && guard++ < 32) {
          top = cur.parentHwnd >>> 0;
          cur = r.windows[top];
        }
      }
      let best = 0, bestZ = -1;
      for (const k of Object.keys(r.windows)) {
        const w = r.windows[k];
        if (!w || w.isChild || w.visible === false || w._minimized) continue;
        const z = w.zOrder || 0;
        if (z > bestZ) { bestZ = z; best = w.hwnd >>> 0; }
      }
      if (!best) return 1;
      return best === top ? 1 : 0;
    },
    get_window_rect: (hwnd, rectPtr) => {
      const mem = new DataView(ctx.getMemory());
      if (!ctx.renderer) {
        // Desktop fallback
        mem.setInt32(rectPtr, 0, true);
        mem.setInt32(rectPtr + 4, 0, true);
        mem.setInt32(rectPtr + 8, 640, true);
        mem.setInt32(rectPtr + 12, 480, true);
        return;
      }
      const we = ctx.exports || (ctx.renderer.wasm && ctx.renderer.wasm.exports);
      // Guard: wnd_window_screen_* call back into get_window_rect for
      // top-levels. A WS_CHILD with parent=0 (or a re-entrant walk) would
      // recurse forever — fall through to the JS window record instead.
      if (!ctx._inGetWindowRect && we && we.wnd_get_style_export && we.wnd_window_screen_x && we.wnd_window_screen_y && we.wnd_screen_w && we.wnd_screen_h) {
        try {
          const style = we.wnd_get_style_export(hwnd) >>> 0;
          if (style & 0x40000000) {
            ctx._inGetWindowRect = true;
            try {
              const x = we.wnd_window_screen_x(hwnd) | 0;
              const y = we.wnd_window_screen_y(hwnd) | 0;
              const w = we.wnd_screen_w(hwnd) | 0;
              const h = we.wnd_screen_h(hwnd) | 0;
              mem.setInt32(rectPtr, x, true);
              mem.setInt32(rectPtr + 4, y, true);
              mem.setInt32(rectPtr + 8, x + w, true);
              mem.setInt32(rectPtr + 12, y + h, true);
              return;
            } finally {
              ctx._inGetWindowRect = false;
            }
          }
        } catch (_) { ctx._inGetWindowRect = false; }
      }
      const win = ctx.renderer.windows[hwnd];
      if (!win) {
        // Child control hwnds live in WAT's CONTROL_GEOM. Walk up to the
        // owning dialog so screen coords are correct.
        // hwnd=0 or unknown → desktop rect
        mem.setInt32(rectPtr, 0, true);
        mem.setInt32(rectPtr + 4, 0, true);
        mem.setInt32(rectPtr + 8, 640, true);
        mem.setInt32(rectPtr + 12, 480, true);
        return;
      }
      mem.setInt32(rectPtr, win.x, true);      // left
      mem.setInt32(rectPtr + 4, win.y, true);   // top
      mem.setInt32(rectPtr + 8, win.x + win.w, true);  // right
      mem.setInt32(rectPtr + 12, win.y + win.h, true);  // bottom
    },
    move_window: (hwnd, x, y, w, h, flags) => {
      if (!ctx.renderer) return;
      const win = ctx.renderer.windows[hwnd];
      if (!win) return;
      // CW_USEDEFAULT (-2147483648) means "keep existing position/size";
      // common when MFC echoes back unset WINDOWPLACEMENT fields.
      const useDefault = v => v === -2147483648 || v === 0x80000000 | 0;
      if (!(flags & 2)) {
        if (!useDefault(x)) win.x = x;
        if (!useDefault(y)) win.y = y;
      }
      if (!(flags & 1)) {
        if (!useDefault(w)) win.w = Math.max(0, w);
        if (!useDefault(h)) win.h = Math.max(0, h);
        // Fixed resource dialogs (Win98 Calculator standard view) can issue a
        // SetWindowPos with the template width and an oversized height while
        // probing/changing layout. Real USER keeps the fixed dialog frame at
        // the template bounds; otherwise our per-window canvas becomes a tall
        // stale gray hit target.
        if (win.isDialog && win._templateW && win._templateH &&
            Math.abs(win.w - win._templateW) <= 8 &&
            win.h > win._templateH + 64) {
          win.w = win._templateW;
          win.h = win._templateH;
        }
      }
      // SWP_SHOWWINDOW=0x40 / SWP_HIDEWINDOW=0x80 — SDL relies on this to reveal
      // the window after SetVideoMode (no explicit ShowWindow(SW_SHOW) call).
      if (flags & 0x40) {
        win.visible = true;
        // Re-bump zOrder on show so popups (combobox dropdowns) reappear ON
        // TOP of the parent dialog. Without this, a hidden popup keeps its
        // last bumped value, but the parent dialog gets bumped on every click
        // that hits it — so the popup ends up behind the dialog the second
        // time it opens.
        win.zOrder = ctx.renderer._nextZ++ + (win.isPopup ? 1000000 : 0);
      }
      if (flags & 0x80) win.visible = false;
      ctx.renderer._computeClientRect(win);
      if (!win.isChild) ctx.renderer.scheduleRepaint();
    },
    destroy_window: (hwnd) => {
      if (!ctx.renderer) return;
      // Drop any per-window menu data the WAT side is holding for this hwnd.
      const we = ctx.exports || (ctx.renderer.wasm && ctx.renderer.wasm.exports);
      if (we && we.menu_clear) we.menu_clear(hwnd);
      for (const k of Object.keys(ctx.renderer.windows)) {
        if (ctx.renderer.windows[k].parentHwnd === hwnd) {
          delete ctx.renderer.windows[k];
        }
      }
      delete ctx.renderer.windows[hwnd];
      ctx.renderer.scheduleRepaint();
    },
    erase_background: (hwnd, hbrBackground) => {
      if (_env.DBG_INV) console.log('[ERASE] hwnd=0x' + hwnd.toString(16) + ' brush=0x' + hbrBackground.toString(16));
      // WM_ERASEBKGND default handler: fill client area with WNDCLASS.hbrBackground
      // hbrBackground=0 means NULL_BRUSH — don't erase (app handles it)
      // Bit 31 (0x80000000) = full client erase: skip child exclusion. Used by
      // InvalidateRect(..., bErase) after DestroyWindow panel swaps (PuTTY
      // config) — groupboxes are transparent in the middle, so excluding their
      // rects leaves ghosted labels from the previous panel.
      hbrBackground = hbrBackground >>> 0;
      const fullErase = (hbrBackground & 0x80000000) !== 0;
      if (fullErase) hbrBackground &= 0x7FFFFFFF;
      if (hbrBackground === 0) return 1;
      if (!ctx.renderer) return 1;
      const win = ctx.renderer.windows[hwnd];
      if (!win) return 1;
      if (!win.clientRect) return 1;
      const { w, h } = win.clientRect;
      if (w <= 0 || h <= 0) return 1;
      // Interpret hbrBackground: small values are COLOR_xxx+1, stock object handles, or GDI brush handles
      // COLOR_WINDOW+1 = 6, COLOR_BTNFACE+1 = 16, COLOR_APPWORKSPACE+1 = 13
      // GetStockObject: WHITE_BRUSH=0, LTGRAY_BRUSH=1, GRAY_BRUSH=2, DKGRAY_BRUSH=3, BLACK_BRUSH=4
      // Our GetStockObject returns 0x30002 for everything, so also check that
      let color;
      if (hbrBackground <= 20) {
        // COLOR_xxx + 1 system color index
        const sysColors = {
          1: '#c0c0c0', // COLOR_SCROLLBAR
          2: '#008080', // COLOR_BACKGROUND/DESKTOP
          3: '#000080', // COLOR_ACTIVECAPTION
          4: '#808080', // COLOR_INACTIVECAPTION
          5: '#c0c0c0', // COLOR_MENU
          6: '#ffffff', // COLOR_WINDOW
          7: '#000000', // COLOR_WINDOWFRAME
          8: '#000000', // COLOR_MENUTEXT
          9: '#000000', // COLOR_WINDOWTEXT
          10: '#ffffff', // COLOR_CAPTIONTEXT
          11: '#c0c0c0', // COLOR_ACTIVEBORDER
          12: '#c0c0c0', // COLOR_INACTIVEBORDER
          13: '#808080', // COLOR_APPWORKSPACE
          14: '#000080', // COLOR_HIGHLIGHT
          15: '#ffffff', // COLOR_HIGHLIGHTTEXT
          16: '#c0c0c0', // COLOR_BTNFACE
        };
        color = sysColors[hbrBackground] || '#c0c0c0';
      } else if (hbrBackground >= 0x30010 && hbrBackground <= 0x30015) {
        // Stock brush handles from GetStockObject (0x30010 + index)
        const stockColors = {
          0x30010: '#ffffff', // WHITE_BRUSH
          0x30011: '#c0c0c0', // LTGRAY_BRUSH
          0x30012: '#808080', // GRAY_BRUSH
          0x30013: '#404040', // DKGRAY_BRUSH
          0x30014: '#000000', // BLACK_BRUSH
          0x30015: null,      // NULL_BRUSH (no fill)
        };
        color = stockColors[hbrBackground];
        if (color === null) return 1; // NULL_BRUSH: don't erase
        if (color === undefined) color = '#c0c0c0';
      } else {
        // GDI brush handle — look up color from object table
        const obj = _gdiObjects[hbrBackground];
        if (obj && obj.type === 'brush') {
          const bc = obj.color;
          color = 'rgb(' + (bc & 0xFF) + ',' + ((bc>>8) & 0xFF) + ',' + ((bc>>16) & 0xFF) + ')';
        } else {
          color = '#c0c0c0'; // fallback to btnFace
        }
      }
      const hdc = host.alloc_window_dc(hwnd, 0);
      const we = ctx.exports || (ctx.renderer.wasm && ctx.renderer.wasm.exports);
      if (!fullErase) {
        if (we && we.dc_apply_client_erase_clip) we.dc_apply_client_erase_clip(hdc, hwnd);
        else if (we && we.dc_apply_client_clip) we.dc_apply_client_clip(hdc, hwnd);
      }
      _drawWithClip(hdc, (t) => {
        t.ctx.fillStyle = color;
        t.ctx.fillRect(t.ox, t.oy, w, h);
      });
      host.release_dc(hdc);
      win.clientPainted = true;
      ctx.renderer.scheduleRepaint();
      return 1;
    },
    set_menu: (hwnd, menuResId) => {
      if (ctx.renderer) ctx.renderer.setMenu(hwnd, menuResId);
    },

    // --- Input (override for interactive/test) ---
    check_input: () => 0,
    check_input_lparam: () => 0,
    check_input_hwnd: () => 0,
    get_async_key_state: (vKey) => ctx.renderer ? ctx.renderer.getAsyncKeyState(vKey) : 0,

    // --- Real GDI implementations ---
    gdi_create_pen: (style, width, color) => {
      return _gdiAlloc({ type: 'pen', style, width, color: color & 0xFFFFFF });
    },
    gdi_create_solid_brush: (color) => {
      return _gdiAlloc({ type: 'brush', color: color & 0xFFFFFF });
    },
    gdi_create_compat_dc: (hdcSrc) => {
      const h = _gdiAlloc({ type: 'dc' });
      const src = _getDcState(hdcSrc);
      if (!globalThis._ccCompatLog) globalThis._ccCompatLog = 0;
      if (globalThis._ccCompatLog++ < 24) {
        console.log('[wine-compat-dc]', 'from', (hdcSrc >>> 0).toString(16), '→', (h >>> 0).toString(16),
          'mode', src && (src.mapMode | 0));
      }
      // Copy map mode + extents so Comic Chat CreateCompatibleDC memDCs
      // under MM_TWIPS keep LP↔DP (panels blit with negative height).
      _dcState[h] = {
        penColor: src.penColor | 0,
        penWidth: src.penWidth || 1,
        brushColor: src.brushColor != null ? src.brushColor : 0xFFFFFF,
        posX: 0,
        posY: 0,
        mapMode: src.mapMode || 1,
        winExtX: src.winExtX,
        winExtY: src.winExtY,
        vpExtX: src.vpExtX,
        vpExtY: src.vpExtY,
        winOrgX: 0,
        winOrgY: 0,
        vpOrgX: 0,
        vpOrgY: 0,
        textColor: src.textColor | 0,
        bkColor: src.bkColor != null ? src.bkColor : 0xFFFFFF,
        bkMode: src.bkMode || 2,
      };
      return h;
    },
    // --- Phase B DC allocators (no WAT caller yet; wired in step 2) ---
    // Allocate a window-DC record. whole=1 → GetWindowDC semantics
    // ((0,0)=window top-left); whole=0 → GetDC/BeginPaint semantics
    // ((0,0)=client top-left). Geometry is resolved from WAT when drawing;
    // the record stores only persistent DC state and the target HWND.
    alloc_window_dc: (hwnd, whole) => {
      hwnd = hwnd >>> 0;
      const rec = Object.assign(_defaultDcState(), {
        kind: whole ? (whole === 2 ? 'nc' : 'whole') : 'window',
        hwnd, ox: 0, oy: 0,
      });
      // Origin resolution is WAT-owned in _resolveDcRecord; the record only
      // remembers the HWND and DC kind.
      if (ctx.renderer && !whole) {
        const we = ctx.exports || (ctx.renderer.wasm && ctx.renderer.wasm.exports);
        if (we && we.wnd_client_screen_x && we.wnd_client_screen_y && we.wnd_window_screen_x && we.wnd_top_level) {
          try {
            const topHwnd = we.wnd_top_level(hwnd) >>> 0;
            rec.ox = (we.wnd_client_screen_x(hwnd) | 0) - (we.wnd_window_screen_x(topHwnd) | 0);
            rec.oy = (we.wnd_client_screen_y(hwnd) | 0) - (we.wnd_window_screen_y(topHwnd) | 0);
          } catch (_) {}
        }
      }
      return _dcAlloc(rec);
    },
    alloc_screen_dc: () => {
      // GetDC(NULL) — paints onto the topmost back-canvas. Resolved at
      // draw time via the same renderer.windows lookup the legacy path
      // does for hwnd=0.
      const rec = Object.assign(_defaultDcState(), {
        kind: 'screen', hwnd: 0, ox: 0, oy: 0,
      });
      return _dcAlloc(rec);
    },
    release_dc: (hdc) => _dcFree(hdc >>> 0),
    gdi_create_compat_bitmap: (hdc, w, h) => {
      w = w | 0; h = h | 0;
      if (w <= 0) w = 1;
      if (h <= 0) h = 1;
      const canvas = _createOffscreen(w, h);
      return _gdiAlloc({ type: 'bitmap', w, h, pixels: new Uint8Array(w * h * 4), canvas });
    },
    gdi_create_bitmap: (w, h, bpp, lpBitsWasm) => {
      w = w | 0; h = h | 0; bpp = bpp | 0;
      if (w <= 0) w = 1;
      if (h <= 0) h = 1;
      const isMono = (bpp === 1);
      // NULL bits: create blank bitmap (all black for mono, all black for color)
      if (!lpBitsWasm) {
        const canvas = _createOffscreen(w, h);
        return _gdiAlloc({ type: 'bitmap', w, h, pixels: new Uint8Array(w * h * 4), canvas, mono: isMono });
      }
      const pixels = new Uint8Array(w * h * 4);
      const mem = new Uint8Array(ctx.getMemory());
      // Row stride: each row is WORD-aligned (padded to 2-byte boundary)
      const rowBytes = Math.ceil((w * bpp) / 16) * 2;
      // DDB rows are top-down
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const di = (y * w + x) * 4;
          if (bpp === 1) {
            // Monochrome: 1=white, 0=black
            const byteIdx = lpBitsWasm + y * rowBytes + (x >> 3);
            const bit = (mem[byteIdx] >> (7 - (x & 7))) & 1;
            pixels[di] = pixels[di+1] = pixels[di+2] = bit ? 255 : 0;
          } else if (bpp === 4) {
            const byteIdx = lpBitsWasm + y * rowBytes + (x >> 1);
            const nibble = (x & 1) ? (mem[byteIdx] & 0xF) : ((mem[byteIdx] >> 4) & 0xF);
            // Standard 16-color VGA palette
            const pal16 = [0x000000,0x800000,0x008000,0x808000,0x000080,0x800080,0x008080,0xC0C0C0,
                           0x808080,0xFF0000,0x00FF00,0xFFFF00,0x0000FF,0xFF00FF,0x00FFFF,0xFFFFFF];
            const c = pal16[nibble] || 0;
            pixels[di] = (c >> 16) & 0xFF; pixels[di+1] = (c >> 8) & 0xFF; pixels[di+2] = c & 0xFF;
          } else if (bpp === 8) {
            const v = mem[lpBitsWasm + y * rowBytes + x];
            pixels[di] = pixels[di+1] = pixels[di+2] = v;
          } else if (bpp === 24) {
            const si = lpBitsWasm + y * rowBytes + x * 3;
            pixels[di] = mem[si+2]; pixels[di+1] = mem[si+1]; pixels[di+2] = mem[si]; // BGR→RGB
          } else if (bpp === 32) {
            const si = lpBitsWasm + y * rowBytes + x * 4;
            pixels[di] = mem[si+2]; pixels[di+1] = mem[si+1]; pixels[di+2] = mem[si]; // BGR→RGB
          }
          pixels[di+3] = 255;
        }
      }
      const canvas = _createOffscreen(w, h);
      if (canvas) {
        const bc = canvas.getContext('2d', { willReadFrequently: true });
        const imgData = bc.createImageData(w, h);
        imgData.data.set(pixels);
        bc.putImageData(imgData, 0, 0);
      }
      return _gdiAlloc({ type: 'bitmap', w, h, pixels, canvas, mono: isMono });
    },
    gdi_create_dib_section: (w, h, bpp, lpBitsWa, lpbmiWa) => {
      w = w | 0; h = h | 0; bpp = bpp | 0;
      if (w <= 0) w = 1;
      if (h <= 0) h = 1;
      // Comic Chat CreateRetainedPanel — always log size (trace.gdi is off).
      // Cap runaway extents before OffscreenCanvas / pixel alloc can wedge.
      if (!globalThis._ccDibLog) globalThis._ccDibLog = 0;
      const dibN = globalThis._ccDibLog++;
      if (dibN < 16) {
        console.log('[wine-dib]', w, 'x', h, bpp + 'bpp');
      }
      // Mark that CreateRetainedPanel reached host; next host call pins hang site.
      globalThis._ccAfterDib = Date.now();
      try {
        if (w > 4096 || h > 4096) {
          console.warn('[wine-dib] clamp huge', w, 'x', h, '→', Math.min(w, 4096), 'x', Math.min(h, 4096));
          w = Math.min(w, 4096);
          h = Math.min(h, 4096);
        }
        // Read palette from BITMAPINFO (header + color table) for paletted formats
        const dv = new DataView(ctx.getMemory());
        const mem = new Uint8Array(ctx.getMemory());
        const biSize = dv.getInt32(lpbmiWa, true);
        const biHeight = dv.getInt32(lpbmiWa + 8, true);
        const bottomUp = biHeight >= 0;
        const clrUsed = dv.getUint32(lpbmiWa + 32, true);
        // 32bpp CreateRetainedPanel still sets biClrUsed=256 — fine. Cap runaway.
        let numColors = clrUsed || (bpp <= 8 ? (1 << bpp) : 0);
        if (numColors > 256) numColors = 256;
        if (bpp > 8 && clrUsed > 256) numColors = 0;
        const palette = [];
        for (let i = 0; i < numColors; i++) {
          const off = lpbmiWa + biSize + i * 4;
          palette.push([mem[off + 2], mem[off + 1], mem[off]]); // BGR → RGB
        }
        if (dibN < 16) console.log('[wine-dib] palette', numColors, 'biSize', biSize, 'clr', clrUsed);
        // Defer OffscreenCanvas — some worker/SwiftShader paths wedge on
        // synchronous canvas alloc under nested send_message. BitBlt path
        // creates the canvas lazily via _getDrawTarget.
        const canvas = null;
        // Record initial (zero) hash so the first blit-time sync becomes a no-op when the
        // guest never wrote directly — GDI draws into the DC can't be wiped by a resync.
        const rowBytes = ((w * bpp + 31) >> 5) << 2;
        const totalBytes = rowBytes * h;
        const step = Math.max(1, (totalBytes / 256) | 0);
        let initHash = 0 | 0;
        for (let off = 0; off < totalBytes; off += step) {
          initHash = (Math.imul(initHash, 31) + mem[(lpBitsWa + off) >>> 0]) | 0;
        }
        const hBmp = _gdiAlloc({
          type: 'bitmap', w, h, bpp,
          pixels: new Uint8Array(w * h * 4),
          canvas,
          dibSection: true,
          lpBitsWa: lpBitsWa >>> 0,
          palette,
          bottomUp,
          _syncedOnce: true,
          _lastSyncHash: initHash,
          // A 1bpp DIB section must be flagged mono like CreateBitmap/
          // CreateDIBitmap already do — otherwise gdi_bitblt's srcIsMono/
          // dstIsMono checks (mono↔color expansion via the dest DC's
          // text/bk color, mono-dest thresholding) silently never fire.
          mono: bpp === 1,
        });
        if (dibN < 16) console.log('[wine-dib] done', (hBmp >>> 0).toString(16), w, 'x', h);
        return hBmp;
      } catch (e) {
        console.error('[wine-dib] FAILED', e && e.message ? e.message : e);
        return _gdiAlloc({
          type: 'bitmap', w: Math.max(w, 1), h: Math.max(h, 1), bpp: bpp || 32,
          pixels: new Uint8Array(4),
          canvas: null,
          dibSection: true,
          lpBitsWa: lpBitsWa >>> 0,
          palette: [],
          bottomUp: true,
          _syncedOnce: true,
          _lastSyncHash: 0,
        });
      }
    },
    gdi_create_dib_bitmap: (lpbmiWa, lpbInitWa, fdwInit) => {
      const mem = new Uint8Array(ctx.getMemory());
      const dv = new DataView(ctx.getMemory());
      // Read BITMAPINFOHEADER
      const biSize = dv.getInt32(lpbmiWa, true);
      const w = dv.getInt32(lpbmiWa + 4, true);
      let h = dv.getInt32(lpbmiWa + 8, true);
      const bottomUp = h > 0;
      h = Math.abs(h);
      const bpp = dv.getUint16(lpbmiWa + 14, true);
      const clrUsed = dv.getUint32(lpbmiWa + 32, true);
      // Read color table for paletted formats
      const palOffset = lpbmiWa + biSize;
      const numColors = clrUsed || (bpp <= 8 ? (1 << bpp) : 0);
      const palette = [];
      for (let i = 0; i < numColors; i++) {
        const off = palOffset + i * 4;
        palette.push([mem[off + 2], mem[off + 1], mem[off]]); // BGR → RGB
      }
      const compression = dv.getUint32(lpbmiWa + 16, true);
      const pixels = new Uint8Array(w * h * 4);
      if (fdwInit === 4 && lpbInitWa) { // CBM_INIT
        const rowBytes = ((w * bpp + 31) >> 5) << 2; // DWORD-aligned
        // RLE8 decompression
        if (compression === 1 && bpp === 8) {
          const indices = new Uint8Array(w * h);
          let p = lpbInitWa, x = 0, y = 0;
          while (p < mem.length) {
            const a = mem[p++], b = mem[p++];
            if (a === 0) {
              if (b === 0) { x = 0; y++; }
              else if (b === 1) break;
              else if (b === 2) { x += mem[p++]; y += mem[p++]; }
              else {
                for (let i = 0; i < b; i++) {
                  if (x < w && y < h) indices[(h - 1 - y) * w + x] = mem[p + i];
                  x++;
                }
                p += b;
                if (b & 1) p++;
              }
            } else {
              for (let i = 0; i < a; i++) {
                if (x < w && y < h) indices[(h - 1 - y) * w + x] = b;
                x++;
              }
            }
          }
          for (let i = 0; i < w * h; i++) {
            const idx = indices[i];
            const di = i * 4;
            if (idx < palette.length) { pixels[di] = palette[idx][0]; pixels[di+1] = palette[idx][1]; pixels[di+2] = palette[idx][2]; }
            pixels[di+3] = 255;
          }
        // RLE4 decompression
        } else if (compression === 2 && bpp === 4) {
          const indices = new Uint8Array(w * h);
          let p = lpbInitWa, x = 0, y = 0;
          while (p < mem.length) {
            const a = mem[p++], b = mem[p++];
            if (a === 0) {
              if (b === 0) { x = 0; y++; }
              else if (b === 1) break;
              else if (b === 2) { x += mem[p++]; y += mem[p++]; }
              else {
                const bytes = (b + 1) >> 1;
                for (let i = 0; i < b; i++) {
                  const byte = mem[p + (i >> 1)];
                  const nib = (i & 1) ? (byte & 0xF) : (byte >> 4);
                  if (x < w && y < h) indices[(h - 1 - y) * w + x] = nib;
                  x++;
                }
                p += bytes;
                if (bytes & 1) p++;
              }
            } else {
              const hi = b >> 4, lo = b & 0xF;
              for (let i = 0; i < a; i++) {
                const nib = (i & 1) ? lo : hi;
                if (x < w && y < h) indices[(h - 1 - y) * w + x] = nib;
                x++;
              }
            }
          }
          for (let i = 0; i < w * h; i++) {
            const idx = indices[i];
            const di = i * 4;
            if (idx < palette.length) { pixels[di] = palette[idx][0]; pixels[di+1] = palette[idx][1]; pixels[di+2] = palette[idx][2]; }
            pixels[di+3] = 255;
          }
        } else {
          // Uncompressed
          for (let y = 0; y < h; y++) {
            const srcY = bottomUp ? (h - 1 - y) : y;
            for (let x = 0; x < w; x++) {
              const di = (y * w + x) * 4;
              let r = 0, g = 0, b = 0;
              if (bpp === 8) {
                const idx = mem[lpbInitWa + srcY * rowBytes + x];
                if (idx < palette.length) { [r, g, b] = palette[idx]; }
              } else if (bpp === 4) {
                const byteIdx = lpbInitWa + srcY * rowBytes + (x >> 1);
                const nibble = (x & 1) ? (mem[byteIdx] & 0xF) : ((mem[byteIdx] >> 4) & 0xF);
                if (nibble < palette.length) { [r, g, b] = palette[nibble]; }
              } else if (bpp === 1) {
                const byteIdx = lpbInitWa + srcY * rowBytes + (x >> 3);
                const bit = (mem[byteIdx] >> (7 - (x & 7))) & 1;
                if (bit < palette.length) { [r, g, b] = palette[bit]; } else { r = g = b = bit ? 255 : 0; }
              } else if (bpp === 24) {
                const si = lpbInitWa + srcY * rowBytes + x * 3;
                b = mem[si]; g = mem[si+1]; r = mem[si+2];
              } else if (bpp === 32) {
                const si = lpbInitWa + srcY * rowBytes + x * 4;
                b = mem[si]; g = mem[si+1]; r = mem[si+2];
              }
              pixels[di] = r; pixels[di+1] = g; pixels[di+2] = b; pixels[di+3] = 255;
            }
          }
        }
      }
      const canvas = _createOffscreen(w, h);
      if (canvas) {
        const bc = canvas.getContext('2d', { willReadFrequently: true });
        const imgData = bc.createImageData(w, h);
        imgData.data.set(pixels);
        bc.putImageData(imgData, 0, 0);
      }
      return _gdiAlloc({ type: 'bitmap', w, h, pixels, canvas, mono: (bpp === 1) });
      },

    gdi_select_object: (hdc, hObj) => {
      const obj = _gdiObjects[hObj];
      const dc = _getDcState(hdc);
      // "Previous" sentinel must match get_current_object defaults so saving+restoring
      // round-trips through our handle table with the correct type. Using a single
      // shared default (e.g. 0x30001) causes brush-restore to be misrouted as a
      // bitmap swap when 0x30001 is typed as bitmap in _gdiObjects.
      let prev = 0x30001;
      if (obj) {
        if (obj.type === 'pen') { prev = dc.selectedPen || 0x30023; dc.selectedPen = hObj; dc.penColor = obj.color; dc.penWidth = obj.width || 1; }
        else if (obj.type === 'brush') { prev = dc.selectedBrush || 0x30010; dc.selectedBrush = hObj; dc.brushColor = obj.color; }
        else if (obj.type === 'bitmap') {
          prev = dc.selectedBitmap || 0x30007; dc.selectedBitmap = hObj;
          if (globalThis._ccWineDbg) {
            if (!globalThis._ccSelBmpLog) globalThis._ccSelBmpLog = 0;
            if (globalThis._ccSelBmpLog++ < 400) {
              console.log('[wine-sel-bmp]', 'hdc', (hdc >>> 0).toString(16), 'bmp', (hObj >>> 0).toString(16),
                obj.w, 'x', obj.h, obj.dibSection ? 'dib' : 'bmp');
            }
          }
        }
        else if (obj.type === 'font') { prev = dc.selectedFont || 0x3001d; dc.selectedFont = hObj; }
      }
      return prev;
    },
    gdi_get_current_object: (hdc, objType) => {
      const dc = _getDcState(hdc);
      // OBJ_PEN=1, OBJ_BRUSH=2, OBJ_PAL=5, OBJ_FONT=6, OBJ_BITMAP=7
      if (objType === 1) return dc.selectedPen || 0x30001;
      if (objType === 2) return dc.selectedBrush || 0x30002;
      if (objType === 5) return 0x30005; // default palette
      if (objType === 6) return dc.selectedFont || 0x3001d;
      if (objType === 7) return dc.selectedBitmap || 0x30007;
      return 0;
    },
    gdi_delete_object: (h) => { delete _gdiObjects[h]; return 1; },
    gdi_delete_dc: (hdc) => { _dcFree(hdc >>> 0); delete _dcState[hdc]; delete _gdiObjects[hdc]; return 1; },
    gdi_get_clip_box: (hdc) => {
      if (!globalThis._ccClipLog) globalThis._ccClipLog = 0;
      if (globalThis._ccClipLog++ < 16) {
        const dc = _getDcState(hdc);
        console.log('[wine-clipbox]', 'hdc', (hdc>>>0).toString(16), 'mode', dc && (dc.mapMode|0));
      }
      const rec = _dcTable.get(hdc);
      if (rec) {
        if (rec.kind === 'mem' && rec.selectedBitmap) {
          const bmp = _gdiObjects[rec.selectedBitmap];
          if (bmp) return (bmp.w & 0xFFFF) | ((bmp.h & 0xFFFF) << 16);
        }
        if (rec.kind === 'screen') {
          const r = ctx.renderer;
          const w = r ? r.canvas.width : 640;
          const h = r ? r.canvas.height : 480;
          return (w & 0xFFFF) | ((h & 0xFFFF) << 16);
        }
        if (ctx.renderer && ctx.renderer.windows) {
          const w = ctx.renderer.windows[rec.hwnd];
          if (w) {
            const width = rec.kind === 'whole' ? w.w : ((w.clientRect && w.clientRect.w) || w.w);
            const height = rec.kind === 'whole' ? w.h : ((w.clientRect && w.clientRect.h) || w.h);
            return (width & 0xFFFF) | ((height & 0xFFFF) << 16);
          }
        }
        return 640 | (480 << 16);
      }
      if (_isWindowDC(hdc)) {
        const hwnd = _hwndFromDC(hdc);
        if (hwnd === 0) return 640 | (480 << 16);
        if (ctx.renderer && ctx.renderer.windows) {
          const w = ctx.renderer.windows[hwnd];
          if (w && w.clientRect) return (w.clientRect.w & 0xFFFF) | ((w.clientRect.h & 0xFFFF) << 16);
        }
        return 640 | (480 << 16);
      }
      const dc = _getDcState(hdc);
      if (dc && dc.selectedBitmap) {
        const bmp = _gdiObjects[dc.selectedBitmap];
        if (bmp) return bmp.w | (bmp.h << 16);
      }
      return 1 | (1 << 16);
    },
    gdi_draw_edge: (hdc, left, top, right, bottom, edge, grfFlags) => {
     // TEMP cb.wine.treeDebug diagnostic (D-chrome round 2) — see the
     // matching [wine-paintdc] log in _legacyGetDrawTarget: confirm whether
     // draw_edge is even reached for the statusbar/toolbar's sunken border.
     if (globalThis._ccWineDbg) {
       const dbgHwnd = _hwndFromDC(hdc);
       const dbgWin = dbgHwnd && ctx.renderer && ctx.renderer.windows[dbgHwnd];
       if (dbgWin && /msctls_statusbar32|ToolbarWindow32/i.test(dbgWin.className || '')) {
         console.log(`[wine-drawedge] cls=${dbgWin.className} hwnd=${_hex(dbgHwnd)} rect=${left},${top},${right},${bottom} edge=0x${(edge>>>0).toString(16)} flags=0x${(grfFlags>>>0).toString(16)}`);
       }
     }
     _drawWithClip(hdc, (t) => {
      const c = t.ctx;
      const ox = t.ox, oy = t.oy;
      // Win32 3D edge colors
      const BF_LEFT = 1, BF_TOP = 2, BF_RIGHT = 4, BF_BOTTOM = 8;
      const BF_FLAT = 0x4000, BF_MONO = 0x8000;
      const isFlat = grfFlags & (BF_FLAT | BF_MONO);
      // Colors: light=white, highlight=0xC0C0C0, shadow=0x808080, dark=0x404040
      const light = '#FFFFFF', hilite = '#C0C0C0', shadow = '#808080', dark = '#404040';
      // Edge type decomposition
      const outerRaised = (edge & 1), outerSunken = (edge & 2);
      const innerRaised = (edge & 4), innerSunken = (edge & 8);
      // Outer edge colors
      let outerTL, outerBR;
      if (isFlat) { outerTL = shadow; outerBR = shadow; }
      else if (outerRaised) { outerTL = light; outerBR = dark; }
      else if (outerSunken) { outerTL = dark; outerBR = light; }
      // Inner edge colors
      let innerTL, innerBR;
      if (isFlat) { innerTL = hilite; innerBR = hilite; }
      else if (innerRaised) { innerTL = hilite; innerBR = shadow; }
      else if (innerSunken) { innerTL = shadow; innerBR = hilite; }
      // Draw helper: horizontal/vertical lines
      const hline = (x, y, w, color) => { c.fillStyle = color; c.fillRect(ox + x, oy + y, w, 1); };
      const vline = (x, y, h, color) => { c.fillStyle = color; c.fillRect(ox + x, oy + y, 1, h); };
      // Outer edge
      if (outerTL || outerBR) {
        if ((grfFlags & BF_TOP) && outerTL) hline(left, top, right - left, outerTL);
        if ((grfFlags & BF_LEFT) && outerTL) vline(left, top, bottom - top, outerTL);
        if ((grfFlags & BF_BOTTOM) && outerBR) hline(left, bottom - 1, right - left, outerBR);
        if ((grfFlags & BF_RIGHT) && outerBR) vline(right - 1, top, bottom - top, outerBR);
        // Shrink for inner edge
        if (grfFlags & BF_TOP) top++;
        if (grfFlags & BF_LEFT) left++;
        if (grfFlags & BF_BOTTOM) bottom--;
        if (grfFlags & BF_RIGHT) right--;
      }
      // Inner edge
      if (innerTL || innerBR) {
        if ((grfFlags & BF_TOP) && innerTL) hline(left, top, right - left, innerTL);
        if ((grfFlags & BF_LEFT) && innerTL) vline(left, top, bottom - top, innerTL);
        if ((grfFlags & BF_BOTTOM) && innerBR) hline(left, bottom - 1, right - left, innerBR);
        if ((grfFlags & BF_RIGHT) && innerBR) vline(right - 1, top, bottom - top, innerBR);
      }
     });
     return 1;
    },
    gdi_fill_rect: (hdc, left, top, right, bottom, hbrush) => {
     const m = _mapRectLogical(hdc, left, top, right, bottom);
     if (!globalThis._ccDrawLog) globalThis._ccDrawLog = 0;
      const _ccPanelDc = _getDcState(hdc).selectedBitmap === 0x400017;
     if ((globalThis._ccWineDbg && _ccPanelDc && globalThis._ccDrawLog++ < 400)) {
       console.log('[wine-draw] FillRect', (hdc>>>0).toString(16), 'log', left, top, right, bottom,
         'dev', Math.round(m.x), Math.round(m.y), Math.round(m.w), Math.round(m.h), 'brush', (hbrush>>>0).toString(16));
     }
     if (m.w <= 0 || m.h <= 0) return 1;
     _drawWithClip(hdc, (t) => {
      const c = t.ctx;
      const x = t.ox + m.x, y = t.oy + m.y, w = m.w, h = m.h;
      // Resolve brush handle to color
      let bc;
      if (hbrush >= 0x30010 && hbrush <= 0x30015) {
        // Stock brush
        const stockColors = { 0x30010: 0xFFFFFF, 0x30011: 0xC0C0C0, 0x30012: 0x808080, 0x30013: 0x404040, 0x30014: 0x000000 };
        bc = stockColors[hbrush];
        if (bc === undefined) return; // NULL_BRUSH
      } else if (hbrush <= 30) {
        // System color brush — handle = COLOR_xxx + 1 (same convention as
        // erase_background's sysColors table; aligned so the two paths
        // agree). Colors are 0xBBGGRR (Win32 COLORREF).
        const sysRGB = {
          1: 0xC0C0C0,   // COLOR_SCROLLBAR
          2: 0x808000,   // COLOR_BACKGROUND/DESKTOP (teal in BGR)
          3: 0x800000,   // COLOR_ACTIVECAPTION (navy)
          4: 0x808080,   // COLOR_INACTIVECAPTION
          5: 0xC0C0C0,   // COLOR_MENU
          6: 0xFFFFFF,   // COLOR_WINDOW
          7: 0x000000,   // COLOR_WINDOWFRAME
          13: 0x808080,  // COLOR_APPWORKSPACE — matches erase_background's
                          // sysColors table (#808080); missing here made the
                          // toolbar's placeholder glyph fill resolve to the
                          // `|| 0xC0C0C0` BTNFACE fallback, i.e. the exact
                          // same color as the button face it's drawn on —
                          // an invisible "glyph" (D-chrome round 2).
          14: 0x800000,  // COLOR_HIGHLIGHT (navy)
          15: 0xFFFFFF,  // COLOR_HIGHLIGHTTEXT
          16: 0xC0C0C0,  // COLOR_BTNFACE
        };
        bc = sysRGB[hbrush] || 0xC0C0C0;
      } else {
        const obj = _gdiObjects[hbrush];
        bc = (obj && obj.type === 'brush') ? obj.color : 0;
      }
      c.fillStyle = `rgb(${bc & 0xFF},${(bc >> 8) & 0xFF},${(bc >> 16) & 0xFF})`;
      c.fillRect(x, y, w, h);
     });
     return 1;
    },
    gdi_offset_rgn: (hrgn, x, y) => {
      const rgn = _gdiObjects[hrgn];
      if (!rgn || rgn.type !== 'region') return 0;
      // Translate every Path2D in every branch via DOMMatrix (fall back to rebuild).
      const xform = (typeof DOMMatrix !== 'undefined') ? new DOMMatrix().translate(x, y) : null;
      for (const ch of rgn.branches) {
        for (const e of ch) {
          if (xform) {
            const p = new Path2D();
            p.addPath(e.path, xform);
            e.path = p;
          }
        }
      }
      rgn.bbox.l += x; rgn.bbox.r += x;
      rgn.bbox.t += y; rgn.bbox.b += y;
      if (rgn.simpleRect) {
        rgn.simpleRect.l += x; rgn.simpleRect.r += x;
        rgn.simpleRect.t += y; rgn.simpleRect.b += y;
      }
      if (rgn.rects) for (const r of rgn.rects) { r.x += x; r.y += y; }
      _traceRgn('OffsetRgn', '0x'+hrgn.toString(16), x, y, 'branches=', rgn.branches.length);
      return rgn.branches.length > 1 ? 3 : 2;
    },
    gdi_fill_rgn: (hdc, hrgn, hbrush) => {
      const rgn = _gdiObjects[hrgn];
      if (!rgn || rgn.type !== 'region') return 0;
      const t = _getDrawTarget(hdc);
      if (!t) return 1;
      const c = t.ctx;
      let bc;
      if (hbrush === 0) {
        bc = _getDcState(hdc).brushColor || 0;
      } else if (hbrush >= 0x30010 && hbrush <= 0x30015) {
        const stockColors = { 0x30010: 0xFFFFFF, 0x30011: 0xC0C0C0, 0x30012: 0x808080, 0x30013: 0x404040, 0x30014: 0x000000 };
        bc = stockColors[hbrush];
        if (bc === undefined) return 1;
      } else if (hbrush <= 30) {
        const sysRGB = { 1: 0xC0C0C0, 2: 0x808000, 3: 0x800000, 4: 0x808080, 5: 0xC0C0C0, 6: 0xFFFFFF, 7: 0x000000, 14: 0x800000, 15: 0xFFFFFF, 16: 0xC0C0C0 };
        bc = sysRGB[hbrush] || 0xC0C0C0;
      } else {
        const obj = _gdiObjects[hbrush];
        bc = (obj && obj.type === 'brush') ? obj.color : 0;
      }
      const fillStyle = `rgb(${bc & 0xFF},${(bc >> 8) & 0xFF},${(bc >> 16) & 0xFF})`;
      // Iterate disjoint branches, fill bbox under each chain's clip.
      for (const chain of rgn.branches) {
        c.save();
        try {
          c.translate(t.ox, t.oy);
          for (const { path, rule, polarity } of chain) {
            if (polarity > 0) {
              c.clip(path, rule);
            } else {
              const notPath = new Path2D();
              notPath.rect(-t.ox, -t.oy, t.canvas.width, t.canvas.height);
              notPath.addPath(path);
              c.clip(notPath, 'evenodd');
            }
          }
          c.translate(-t.ox, -t.oy);
          c.fillStyle = fillStyle;
          const bb = rgn.bbox;
          c.fillRect(t.ox + bb.l, t.oy + bb.t, bb.r - bb.l, bb.b - bb.t);
        } finally { c.restore(); }
      }
      return 1;
    },
    gdi_gradient_fill_h: (hdc, left, top, right, bottom, colorL, colorR) => {
      _drawWithClip(hdc, (t) => {
        const c = t.ctx;
        const x = t.ox + left, y = t.oy + top, w = right - left, h = bottom - top;
        if (w <= 0 || h <= 0) return;
        const rgb = (cr) => `rgb(${cr & 0xFF},${(cr >> 8) & 0xFF},${(cr >> 16) & 0xFF})`;
        const grad = c.createLinearGradient(x, y, x + w, y);
        grad.addColorStop(0, rgb(colorL));
        grad.addColorStop(1, rgb(colorR));
        c.fillStyle = grad;
        c.fillRect(x, y, w, h);
      });
      return 1;
    },
    gdi_draw_focus_rect: (hdc, left, top, right, bottom) => {
      // Win98 focus rect is a stipple of every other pixel, not a Canvas
      // dashed stroke. setLineDash([1,1]) + strokeRect renders as a solid
      // line under both node-canvas and browser sub-pixel strokes — draw
      // the dots explicitly via 1×1 fillRects so it's pixel-perfect.
      _drawWithClip(hdc, (t) => {
        const c = t.ctx;
        const x0 = t.ox + left, y0 = t.oy + top;
        const x1 = t.ox + right - 1, y1 = t.oy + bottom - 1;
        c.save();
        c.fillStyle = '#000';
        for (let x = x0; x <= x1; x += 2) { c.fillRect(x, y0, 1, 1); c.fillRect(x, y1, 1, 1); }
        for (let y = y0 + 2; y <= y1 - 2; y += 2) { c.fillRect(x0, y, 1, 1); c.fillRect(x1, y, 1, 1); }
        c.restore();
      });
      return 1;
    },
    gdi_rectangle: (hdc, left, top, right, bottom) => {
      const dc = _getDcState(hdc);
      const m = _mapRectLogical(hdc, left, top, right, bottom);
      if (!globalThis._ccDrawLog) globalThis._ccDrawLog = 0;
      const _ccPanelDc = _getDcState(hdc).selectedBitmap === 0x400017;
      if ((globalThis._ccWineDbg && _ccPanelDc && globalThis._ccDrawLog++ < 400)) {
        console.log('[wine-draw] Rectangle', (hdc>>>0).toString(16), 'log', left, top, right, bottom,
          'dev', Math.round(m.x), Math.round(m.y), Math.round(m.w), Math.round(m.h),
          'brush', (dc.brushColor>>>0).toString(16), 'pen', (dc.penColor>>>0).toString(16));
      }
      if (m.w <= 0 || m.h <= 0) return 1;
      _drawWithClip(hdc, (t) => {
        const c = t.ctx;
        const x = t.ox + m.x, y = t.oy + m.y, w = m.w, h = m.h;
        const bc = dc.brushColor || 0;
        c.fillStyle = `rgb(${bc & 0xFF},${(bc >> 8) & 0xFF},${(bc >> 16) & 0xFF})`;
        c.fillRect(x, y, w, h);
        const pc = dc.penColor || 0;
        c.strokeStyle = `rgb(${pc & 0xFF},${(pc >> 8) & 0xFF},${(pc >> 16) & 0xFF})`;
        c.lineWidth = _lpLenToDp(dc, dc.penWidth || 1);
        c.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
      });
      return 1;
    },
    gdi_ellipse: (hdc, left, top, right, bottom) => {
      const dc = _getDcState(hdc);
      const m = _mapRectLogical(hdc, left, top, right, bottom);
      if (!globalThis._ccDrawLog) globalThis._ccDrawLog = 0;
      const _ccPanelDc = _getDcState(hdc).selectedBitmap === 0x400017;
      if ((globalThis._ccWineDbg && _ccPanelDc && globalThis._ccDrawLog++ < 400)) {
        console.log('[wine-draw] Ellipse', (hdc>>>0).toString(16), 'log', left, top, right, bottom,
          'dev', Math.round(m.x), Math.round(m.y), Math.round(m.w), Math.round(m.h),
          'brush', (dc.brushColor>>>0).toString(16), 'pen', (dc.penColor>>>0).toString(16));
      }
      // TEMP cb.wine.treeDebug diagnostic (gap G4, emotion wheel) — small
      // ellipses (the bodycam bull's-eye circle, ~38x38) don't live on the
      // 0x400017 comic-panel DC, so the block above never fires for them.
      if (globalThis._ccWineDbg && Math.abs(m.w) <= 80 && Math.abs(m.h) <= 80) {
        if (!globalThis._ccEllipseSmallN) globalThis._ccEllipseSmallN = 0;
        if (globalThis._ccEllipseSmallN++ < 40) {
          console.log('[wine-draw-small] Ellipse', 'hdc', (hdc >>> 0).toString(16),
            'hwnd', (_hwndFromDC(hdc) >>> 0).toString(16), 'log', left, top, right, bottom,
            'dev', Math.round(m.x), Math.round(m.y), Math.round(m.w), Math.round(m.h));
        }
      }
      if (m.w <= 0 || m.h <= 0) return 1;
      _drawWithClip(hdc, (t) => {
        const c = t.ctx;
        const cx = t.ox + m.x + m.w / 2, cy = t.oy + m.y + m.h / 2;
        const rx = m.w / 2, ry = m.h / 2;
        c.beginPath();
        c.ellipse(cx, cy, Math.abs(rx), Math.abs(ry), 0, 0, Math.PI * 2);
        const bc = dc.brushColor;
        c.fillStyle = `rgb(${bc & 0xFF},${(bc >> 8) & 0xFF},${(bc >> 16) & 0xFF})`;
        c.fill();
        const pc = dc.penColor;
        c.strokeStyle = `rgb(${pc & 0xFF},${(pc >> 8) & 0xFF},${(pc >> 16) & 0xFF})`;
        c.lineWidth = _lpLenToDp(dc, dc.penWidth);
        c.stroke();
      });
      return 1;
    },
    gdi_polygon: (hdc, pointsWA, nCount) => {
      if (nCount < 2) return 1;
      const dv = new DataView(ctx.getMemory());
      const dc = _getDcState(hdc);
      _drawWithClip(hdc, (t) => {
        const c = t.ctx;
        c.beginPath();
        const p0 = _mapPtLogical(hdc, dv.getInt32(pointsWA, true), dv.getInt32(pointsWA + 4, true));
        c.moveTo(t.ox + p0.x, t.oy + p0.y);
        for (let i = 1; i < nCount; i++) {
          const p = _mapPtLogical(
            hdc,
            dv.getInt32(pointsWA + i * 8, true),
            dv.getInt32(pointsWA + i * 8 + 4, true),
          );
          c.lineTo(t.ox + p.x, t.oy + p.y);
        }
        c.closePath();
        const bc = dc.brushColor;
        c.fillStyle = `rgb(${bc & 0xFF},${(bc >> 8) & 0xFF},${(bc >> 16) & 0xFF})`;
        c.fill();
        const pc = dc.penColor;
        c.strokeStyle = `rgb(${pc & 0xFF},${(pc >> 8) & 0xFF},${(pc >> 16) & 0xFF})`;
        c.lineWidth = _lpLenToDp(dc, dc.penWidth);
        c.stroke();
      });
      return 1;
    },
    gdi_create_rect_rgn: (l, t, r, b) => {
      const h = _gdiAlloc(_makeRectRgn(l, t, r, b));
      _traceRgn('CreateRectRgn', l, t, r, b, '→', '0x'+h.toString(16));
      return h;
    },
    gdi_create_ellipse_rgn: (l, t, r, b) => {
      const h = _gdiAlloc(_makeEllipseRgn(l, t, r, b));
      _traceRgn('CreateEllipticRgn', l, t, r, b, '→', '0x'+h.toString(16));
      return h;
    },
    gdi_create_polygon_rgn: (ptsWA, n, fillMode) => {
      const dv = new DataView(ctx.getMemory());
      const pts = [];
      for (let i = 0; i < n; i++) {
        pts.push({
          x: dv.getInt32(ptsWA + i * 8, true),
          y: dv.getInt32(ptsWA + i * 8 + 4, true),
        });
      }
      const h = _gdiAlloc(_makePolygonRgn(pts, fillMode));
      _traceRgn('CreatePolygonRgn', 'n=', n, 'fill=', fillMode, '→', '0x'+h.toString(16));
      return h;
    },
    gdi_get_rgn_box: (hrgn, lprectWA) => {
      const rgn = _gdiObjects[hrgn];
      if (!rgn || rgn.type !== 'region') return 0;
      if (lprectWA) {
        const dv = new DataView(ctx.getMemory());
        dv.setInt32(lprectWA, rgn.bbox.l, true);
        dv.setInt32(lprectWA + 4, rgn.bbox.t, true);
        dv.setInt32(lprectWA + 8, rgn.bbox.r, true);
        dv.setInt32(lprectWA + 12, rgn.bbox.b, true);
      }
      const empty = (rgn.bbox.r <= rgn.bbox.l) || (rgn.bbox.b <= rgn.bbox.t);
      if (empty) return 1;
      return rgn.branches.length > 1 ? 3 : 2;
    },
    gdi_set_rect_rgn: (hrgn, l, t, r, b) => {
      const rgn = _gdiObjects[hrgn];
      if (!rgn || rgn.type !== 'region') return 0;
      const fresh = _makeRectRgn(l, t, r, b);
      rgn.branches = fresh.branches;
      rgn.bbox = fresh.bbox;
      rgn.simpleRect = fresh.simpleRect;
      rgn.rects = fresh.rects;
      return 1;
    },
    gdi_combine_rgn: (hrgnDst, hrgnSrc1, hrgnSrc2, fnCombineMode) => {
      const r1 = _gdiObjects[hrgnSrc1];
      const dst = _gdiObjects[hrgnDst];
      if (!r1 || r1.type !== 'region' || !dst || dst.type !== 'region') return 0;
      // RGN_COPY only needs src1; everything else needs src2.
      let result;
      try {
        if (fnCombineMode === 5) {
          result = _cloneRgn(r1);
        } else {
          const r2 = _gdiObjects[hrgnSrc2];
          if (!r2 || r2.type !== 'region') return 0;
          result = _combineRgn(fnCombineMode, r1, r2);
        }
      } catch (e) {
        console.error('[rgn] CombineRgn failed:', e.message);
        throw e;
      }
      dst.branches = result.branches;
      dst.bbox = result.bbox;
      dst.simpleRect = null; // any combine clears simpleRect
      dst.rects = result.rects;
      _traceRgn('CombineRgn mode=', fnCombineMode, 'dst=', '0x'+hrgnDst.toString(16),
        'branches=', dst.branches.length);
      const empty = (dst.bbox.r <= dst.bbox.l) || (dst.bbox.b <= dst.bbox.t);
      if (empty) return 1;
      return dst.branches.length > 1 ? 3 : 2;
    },
    gdi_set_window_rgn: (hwnd, hrgn, redraw) => {
      const rgn = _gdiObjects[hrgn];
      if (!rgn || rgn.type !== 'region') return 0;
      if (ctx.renderer) {
        ctx.renderer.setWindowRgn(hwnd, rgn);
        if (redraw) ctx.renderer.scheduleRepaint();
      }
      return 1;
    },
    gdi_select_clip_rgn: (hdc, hrgn) => {
      const dc = _getDcState(hdc);
      if (hrgn === 0) { dc.clipRgn = null; _traceRgn('SelectClipRgn(NULL) on', '0x'+hdc.toString(16)); return 1; }
      const rgn = _gdiObjects[hrgn];
      if (!rgn || rgn.type !== 'region') return 0;
      dc.clipRgn = _cloneRgn(rgn);
      _traceRgn('SelectClipRgn', '0x'+hdc.toString(16), '←', '0x'+hrgn.toString(16),
        'branches=', dc.clipRgn.branches.length);
      const empty = (dc.clipRgn.bbox.r <= dc.clipRgn.bbox.l) || (dc.clipRgn.bbox.b <= dc.clipRgn.bbox.t);
      if (empty) return 1;
      return dc.clipRgn.branches.length > 1 ? 3 : 2;
    },
    gdi_ext_select_clip_rgn: (hdc, hrgn, fnMode) => {
      const dc = _getDcState(hdc);
      // fnMode: 1=AND, 2=OR, 3=XOR, 4=DIFF, 5=COPY  (matches CombineRgn modes)
      if (fnMode === 5 || hrgn === 0) {
        if (hrgn === 0) { dc.clipRgn = null; return 1; }
        const rgn = _gdiObjects[hrgn];
        if (!rgn || rgn.type !== 'region') return 0;
        dc.clipRgn = _cloneRgn(rgn);
        return dc.clipRgn.branches.length > 1 ? 3 : 2;
      }
      const rgn = _gdiObjects[hrgn];
      if (!rgn || rgn.type !== 'region') return 0;
      const base = dc.clipRgn || _makeRectRgn(-1 << 30, -1 << 30, 1 << 30, 1 << 30);
      try {
        dc.clipRgn = _combineRgn(fnMode, base, rgn);
      } catch (e) {
        console.error('[rgn] ExtSelectClipRgn failed:', e.message);
        throw e;
      }
      const empty = (dc.clipRgn.bbox.r <= dc.clipRgn.bbox.l) || (dc.clipRgn.bbox.b <= dc.clipRgn.bbox.t);
      if (empty) return 1;
      return dc.clipRgn.branches.length > 1 ? 3 : 2;
    },
    gdi_exclude_clip_rect: (hdc, l, t, r, b) => {
      const dc = _getDcState(hdc);
      const rect = _makeRectRgn(l, t, r, b);
      const base = dc.clipRgn || _makeRectRgn(-1 << 30, -1 << 30, 1 << 30, 1 << 30);
      dc.clipRgn = _combineRgn(4, base, rect);
      _traceRgn('ExcludeClipRect', '0x'+hdc.toString(16), l, t, r, b,
        'branches=', dc.clipRgn.branches.length);
      const empty = (dc.clipRgn.bbox.r <= dc.clipRgn.bbox.l) || (dc.clipRgn.bbox.b <= dc.clipRgn.bbox.t);
      if (empty) return 1;
      return dc.clipRgn.branches.length > 1 ? 3 : 2;
    },
    // WAT owns Win32 update regions. These imports remain only as compatibility
    // shims for stale builds; current WAT calls host.invalidate solely to
    // schedule canvas compositing.
    invalidate_rect: (hwnd, l, t, r, b, erase) => {
      if (!hwnd) return;
      if (ctx.renderer) ctx.renderer.invalidate(hwnd);
    },
    invalidate_rgn: (hwnd, hrgn, erase) => {
      if (!hwnd) return;
      if (ctx.renderer) ctx.renderer.invalidate(hwnd);
    },
    validate_rect: (hwnd, l, t, r, b) => {
      return 1;
    },
    validate_rgn: (hwnd, hrgn) => {
      return 1;
    },
    get_update_rect: (hwnd, rectWA) => {
      if (rectWA) {
        const dv = new DataView(ctx.getMemory());
        dv.setInt32(rectWA, 0, true); dv.setInt32(rectWA + 4, 0, true);
        dv.setInt32(rectWA + 8, 0, true); dv.setInt32(rectWA + 12, 0, true);
      }
      return 0;
    },
    get_update_rgn: (hwnd, dstHrgn) => {
      const dst = _gdiObjects[dstHrgn];
      if (!dst || dst.type !== 'region') return 0;
      const fresh = _makeRectRgn(0, 0, 0, 0);
      dst.branches = fresh.branches; dst.bbox = fresh.bbox;
      dst.simpleRect = null; dst.rects = fresh.rects;
      return 1;
    },
    next_dirty_hwnd: () => {
      return 0;
    },
    seed_child_paints: () => 0,
    begin_paint_clip: (hdc, hwnd, rectWA) => {
      if (rectWA) {
        const dv = new DataView(ctx.getMemory());
        dv.setInt32(rectWA, 0, true); dv.setInt32(rectWA + 4, 0, true);
        dv.setInt32(rectWA + 8, 0, true); dv.setInt32(rectWA + 12, 0, true);
      }
      return 0;
    },
    // Compatibility for stale prebuilt wasm artifacts. Current WAT computes
    // window visibility clips itself via dc_apply_* helpers.
    apply_window_clip: () => 1,
    gdi_intersect_clip_rect: (hdc, l, t, r, b) => {
      const dc = _getDcState(hdc);
      // Clip rects are logical — convert so MM_TWIPS OnDraw clips device space.
      const m = _mapRectLogical(hdc, l, t, r, b);
      const rect = _makeRectRgn(m.x, m.y, m.x + m.w, m.y + m.h);
      const base = dc.clipRgn || _makeRectRgn(-1 << 30, -1 << 30, 1 << 30, 1 << 30);
      dc.clipRgn = _combineRgn(1, base, rect);
      _traceRgn('IntersectClipRect', '0x'+hdc.toString(16), l, t, r, b,
        '→', m.x, m.y, m.w, m.h,
        'branches=', dc.clipRgn.branches.length);
      const empty = (dc.clipRgn.bbox.r <= dc.clipRgn.bbox.l) || (dc.clipRgn.bbox.b <= dc.clipRgn.bbox.t);
      if (empty) return 1;
      return dc.clipRgn.branches.length > 1 ? 3 : 2;
    },
    gdi_move_to: (hdc, x, y) => {
      const dc = _getDcState(hdc);
      // Keep current position in logical units (Win32); LineTo maps both ends.
      dc.posX = x; dc.posY = y;
      return 1;
    },
    gdi_line_to: (hdc, x, y) => {
      const dc = _getDcState(hdc);
      const a = _mapPtLogical(hdc, dc.posX, dc.posY);
      const b = _mapPtLogical(hdc, x, y);
      _drawWithClip(hdc, (t) => {
        const c = t.ctx;
        const pc = dc.penColor;
        c.strokeStyle = `rgb(${pc & 0xFF},${(pc >> 8) & 0xFF},${(pc >> 16) & 0xFF})`;
        c.lineWidth = _lpLenToDp(dc, dc.penWidth);
        c.beginPath();
        c.moveTo(t.ox + a.x + 0.5, t.oy + a.y + 0.5);
        c.lineTo(t.ox + b.x + 0.5, t.oy + b.y + 0.5);
        c.stroke();
      });
      dc.posX = x; dc.posY = y;
      return 1;
    },
    gdi_arc: (hdc, left, top, right, bottom, xStart, yStart, xEnd, yEnd) => {
      const dc = _getDcState(hdc);
      const m = _mapRectLogical(hdc, left, top, right, bottom);
      const s0 = _mapPtLogical(hdc, xStart, yStart);
      const s1 = _mapPtLogical(hdc, xEnd, yEnd);
      if (m.w <= 0 || m.h <= 0) return 1;
      _drawWithClip(hdc, (t) => {
        const c = t.ctx;
        const cx = t.ox + m.x + m.w / 2, cy = t.oy + m.y + m.h / 2;
        const rx = m.w / 2, ry = m.h / 2;
        const startAngle = Math.atan2((t.oy + s0.y) - cy, (t.ox + s0.x) - cx);
        const endAngle = Math.atan2((t.oy + s1.y) - cy, (t.ox + s1.x) - cx);
        c.beginPath();
        c.ellipse(cx, cy, Math.abs(rx), Math.abs(ry), 0, startAngle, endAngle, true);
        const pc = dc.penColor;
        c.strokeStyle = `rgb(${pc & 0xFF},${(pc >> 8) & 0xFF},${(pc >> 16) & 0xFF})`;
        c.lineWidth = _lpLenToDp(dc, dc.penWidth);
        c.stroke();
      });
      return 1;
    },
    // PolyBezierTo(hdc, lppt, cCount) — cCount must be a multiple of 3 (one
    // cubic Bezier segment per 3 points), chained from the DC's CURRENT
    // POSITION (no explicit start point in the array). Used by Comic Chat's
    // CreateBalloonSpline (balloon.cpp DrawArc2 → PolyBezierTo) to approximate
    // the cloud outline's rounded corners — unimplemented, this hard-crashed
    // ("UNIMPLEMENTED API: PolyBezierTo" → WASM unreachable trap) the instant
    // a second panel's balloon tried to paint.
    gdi_poly_bezier_to: (hdc, pointsWA, nCount) => {
      const dc = _getDcState(hdc);
      const segs = Math.floor(nCount / 3);
      if (!globalThis._ccDrawLog) globalThis._ccDrawLog = 0;
      const _ccPanelDc = _getDcState(hdc).selectedBitmap === 0x400017;
      if ((globalThis._ccWineDbg && _ccPanelDc && globalThis._ccDrawLog++ < 400)) {
        console.log('[wine-draw] PolyBezierTo', (hdc>>>0).toString(16), 'n', nCount, 'segs', segs,
          'from', dc.posX, dc.posY, 'pen', (dc.penColor>>>0).toString(16),
          // DEBUG (temp, gap G3 diagnosis): the balloon outline's pen WIDTH is
          // used verbatim as canvas lineWidth (device CSS px) below — CreatePen's
          // nWidth is LOGICAL units (twips under Comic Chat's MM_TWIPS panel
          // DCs), never run through the LP→DP scale the way every fill/stroke
          // rect/point already is. A moderate logical width (tens of twips,
          // intended as a ~1-4 device-px outline) would render as tens of CSS
          // PIXELS thick — enough for a big looping balloon-outline stroke to
          // blanket most of a 153x153 panel in solid black.
          'penWidth', dc.penWidth);
      }
      if (segs < 1) return 1;
      const dv = new DataView(ctx.getMemory());
      const startX = dc.posX, startY = dc.posY;
      _drawWithClip(hdc, (t) => {
        const c = t.ctx;
        const p0 = _mapPtLogical(hdc, startX, startY);
        c.beginPath();
        c.moveTo(t.ox + p0.x + 0.5, t.oy + p0.y + 0.5);
        for (let s = 0; s < segs; s++) {
          const base = pointsWA + s * 3 * 8;
          const p1 = _mapPtLogical(hdc, dv.getInt32(base, true), dv.getInt32(base + 4, true));
          const p2 = _mapPtLogical(hdc, dv.getInt32(base + 8, true), dv.getInt32(base + 12, true));
          const p3 = _mapPtLogical(hdc, dv.getInt32(base + 16, true), dv.getInt32(base + 20, true));
          c.bezierCurveTo(
            t.ox + p1.x + 0.5, t.oy + p1.y + 0.5,
            t.ox + p2.x + 0.5, t.oy + p2.y + 0.5,
            t.ox + p3.x + 0.5, t.oy + p3.y + 0.5,
          );
        }
        const pc = dc.penColor;
        c.strokeStyle = `rgb(${pc & 0xFF},${(pc >> 8) & 0xFF},${(pc >> 16) & 0xFF})`;
        c.lineWidth = _lpLenToDp(dc, dc.penWidth);
        c.stroke();
      });
      // Win32: current position advances to the final endpoint.
      const lastBase = pointsWA + (segs - 1) * 3 * 8 + 16;
      dc.posX = dv.getInt32(lastBase, true);
      dc.posY = dv.getInt32(lastBase + 4, true);
      return 1;
    },
    // PolyBezier(hdc, lppt, cCount) — cCount = 1 + 3n; point[0] is the start
    // (does NOT consult/modify the DC's current position), then n chained
    // cubic segments.
    gdi_poly_bezier: (hdc, pointsWA, nCount) => {
      const dc = _getDcState(hdc);
      const segs = Math.floor((nCount - 1) / 3);
      if (!globalThis._ccDrawLog) globalThis._ccDrawLog = 0;
      const _ccPanelDc = _getDcState(hdc).selectedBitmap === 0x400017;
      if ((globalThis._ccWineDbg && _ccPanelDc && globalThis._ccDrawLog++ < 400)) {
        console.log('[wine-draw] PolyBezier', (hdc>>>0).toString(16), 'n', nCount, 'segs', segs);
      }
      if (nCount < 4 || segs < 1) return 1;
      const dv = new DataView(ctx.getMemory());
      _drawWithClip(hdc, (t) => {
        const c = t.ctx;
        const p0 = _mapPtLogical(hdc, dv.getInt32(pointsWA, true), dv.getInt32(pointsWA + 4, true));
        c.beginPath();
        c.moveTo(t.ox + p0.x + 0.5, t.oy + p0.y + 0.5);
        for (let s = 0; s < segs; s++) {
          const base = pointsWA + (1 + s * 3) * 8;
          const p1 = _mapPtLogical(hdc, dv.getInt32(base, true), dv.getInt32(base + 4, true));
          const p2 = _mapPtLogical(hdc, dv.getInt32(base + 8, true), dv.getInt32(base + 12, true));
          const p3 = _mapPtLogical(hdc, dv.getInt32(base + 16, true), dv.getInt32(base + 20, true));
          c.bezierCurveTo(
            t.ox + p1.x + 0.5, t.oy + p1.y + 0.5,
            t.ox + p2.x + 0.5, t.oy + p2.y + 0.5,
            t.ox + p3.x + 0.5, t.oy + p3.y + 0.5,
          );
        }
        const pc = dc.penColor;
        c.strokeStyle = `rgb(${pc & 0xFF},${(pc >> 8) & 0xFF},${(pc >> 16) & 0xFF})`;
        c.lineWidth = _lpLenToDp(dc, dc.penWidth);
        c.stroke();
      });
      return 1;
    },
    // PolylineTo(hdc, lppt, cCount) — like Polyline, but chains from the DC's
    // current position instead of treating point[0] as the MoveTo target, and
    // advances current position to the final point.
    gdi_polyline_to: (hdc, pointsWA, nCount) => {
      const dc = _getDcState(hdc);
      if (!globalThis._ccDrawLog) globalThis._ccDrawLog = 0;
      const _ccPanelDc = _getDcState(hdc).selectedBitmap === 0x400017;
      if ((globalThis._ccWineDbg && _ccPanelDc && globalThis._ccDrawLog++ < 400)) {
        console.log('[wine-draw] PolylineTo', (hdc>>>0).toString(16), 'n', nCount, 'from', dc.posX, dc.posY);
      }
      if (nCount < 1) return 1;
      const dv = new DataView(ctx.getMemory());
      const startX = dc.posX, startY = dc.posY;
      _drawWithClip(hdc, (t) => {
        const c = t.ctx;
        const p0 = _mapPtLogical(hdc, startX, startY);
        c.beginPath();
        c.moveTo(t.ox + p0.x + 0.5, t.oy + p0.y + 0.5);
        for (let i = 0; i < nCount; i++) {
          const p = _mapPtLogical(
            hdc,
            dv.getInt32(pointsWA + i * 8, true),
            dv.getInt32(pointsWA + i * 8 + 4, true),
          );
          c.lineTo(t.ox + p.x + 0.5, t.oy + p.y + 0.5);
        }
        const pc = dc.penColor;
        c.strokeStyle = `rgb(${pc & 0xFF},${(pc >> 8) & 0xFF},${(pc >> 16) & 0xFF})`;
        c.lineWidth = _lpLenToDp(dc, dc.penWidth);
        c.stroke();
      });
      const lastBase = pointsWA + (nCount - 1) * 8;
      dc.posX = dv.getInt32(lastBase, true);
      dc.posY = dv.getInt32(lastBase + 4, true);
      return 1;
    },
    gdi_bitblt: (dstDC, dx, dy, w, bh, srcDC, sx, sy, rop) => {
      // Logical → device (MM_TWIPS + negative height for Comic Chat panels).
      // Win32 BitBlt takes logical units; height=-unitHeight under Y-up modes
      // used to hit our `bh <= 0` guard and never paint the comic page.
      const _inDx = dx, _inDy = dy, _inW = w, _inH = bh;
      const dstDcState = _getDcState(dstDC);
      const dstR = _logicalRectToDevice(dstDC, dx, dy, w, bh);
      const srcOrigin = _lpToDp(_getDcState(srcDC), sx, sy);
      const dUn = _unbakeOrg(dstDC, dstR.x, dstR.y);
      const sUn = _unbakeOrg(srcDC, srcOrigin.x, srcOrigin.y);
      dx = dUn.x;
      dy = dUn.y;
      w = dstR.w;
      bh = dstR.h;
      sx = sUn.x;
      sy = sUn.y;
      if (!globalThis._ccBltLog) globalThis._ccBltLog = 0;
      const _mm = dstDcState.mapMode | 0;
      // Always log MM_TWIPS panel blits; cap other modes.
      if (_mm === 6 || globalThis._ccBltLog++ < 12) {
        console.log(
          "[wine-blt]",
          "mode",
          _mm,
          "in",
          _inDx,
          _inDy,
          _inW,
          _inH,
          "→",
          dx,
          dy,
          w,
          bh,
          "ext",
          dstDcState.winExtX,
          dstDcState.vpExtX,
          dstDcState.vpExtY,
          "dst",
          (dstDC >>> 0).toString(16),
          "src",
          (srcDC >>> 0).toString(16),
          "rop",
          "0x" + (rop >>> 0).toString(16),
        );
      }
      if (globalThis._ccWineDbg) {
        if (!globalThis._bltDbgN) globalThis._bltDbgN = 0;
        if (globalThis._bltDbgN++ < 200) {
          console.log("[wine-blt2]", "dst", (dstDC >>> 0).toString(16), (_inDx | 0), (_inDy | 0), (_inW | 0), (_inH | 0),
            "src", (srcDC >>> 0).toString(16), (sx | 0), (sy | 0), "rop", "0x" + (rop >>> 0).toString(16));
        }
      }
      // Comic Chat panel blit — signal guest-main to skip the post-SAY sync
      // WM_PAINT (that path re-enters OnDraw and can burn 64k+ chunks at park).
      if (_mm === 6 && Math.abs(_inW) > 0 && Math.abs(_inH) > 0) {
        globalThis._ccGotBlt6 = true;
      }
      // Guard against 0-size blits (e.g. 0x0 windows) — canvas throws IndexSizeError
      if (w <= 0 || bh <= 0) return 1;
      // Comic Chat sometimes BitBlts twip extents on an MM_TEXT DC (mapMode 0
      // / undefined extents). Prefer scaling as MM_TWIPS@96dpi (÷15) over
      // skipping — skip left PageView blank after Go To / cooked say.
      // Panel unitWidth can be <<200 twips when layout is still settling;
      // height alone is enough to recognize a twip blit (e.g. 72×12891).
      if (w > 4096 || bh > 4096) {
        if ((_mm === 0 || _mm === 6) && w < 50000 && bh < 50000 && (w > 40 || bh > 1000)) {
          const tw = Math.max(1, Math.round(w / 15));
          const th = Math.max(1, Math.round(Math.abs(bh) / 15));
          if (!globalThis._ccBltScale) globalThis._ccBltScale = 0;
          if (globalThis._ccBltScale++ < 12) {
            console.warn("[wine-blt] scale twips", w, "x", bh, "→", tw, "x", th, "mode", _mm);
          }
          w = tw;
          bh = th;
        } else {
          if (!globalThis._ccBltHuge) globalThis._ccBltHuge = 0;
          if (globalThis._ccBltHuge++ < 8) {
            console.warn("[wine-blt] skip huge", w, "x", bh, "mode", _mm);
          }
          return 1;
        }
      }
      const isSrcWindow = _isWindowDcAny(srcDC);
      const isDstWindow = _isWindowDcAny(dstDC);
      // ROP constants
      const SRCCOPY     = 0x00CC0020;
      const NOTSRCCOPY  = 0x00330008;
      const SRCAND      = 0x008800C6;
      const SRCPAINT    = 0x00EE0086;
      const SRCINVERT   = 0x00660046;
      const BLACKNESS   = 0x00000042;
      const WHITENESS   = 0x00FF0062;
      const PATCOPY     = 0x00F00021;
      const DSTINVERT   = 0x00550009;

      // Resolve source and destination canvases + offsets
      const srcTarget = _getDrawTarget(srcDC);
      const dstTarget = _getDrawTarget(dstDC);
      const dstHwnd = isDstWindow ? _hwndFromDcAny(dstDC) : 0;
      // Present window BitBlts to the visible wine view. Mode-6 panels need
      // sync repaint() — scheduleRepaint/rAF is starved under soft-hold.
      // Must run for Phase-B window DCs (_isWindowDcAny) AND on the SRCCOPY
      // early-return path (Comic Chat panel BitBlt is always SRCCOPY).
      const presentDstWindow = () => {
        if (!isDstWindow || !ctx.renderer) return;
        if (_mm === 6 && typeof ctx.renderer.repaint === "function") {
          try {
            const _t0 = Date.now();
            globalThis._ccRepaintDepth = (globalThis._ccRepaintDepth || 0) + 1;
            try {
              ctx.renderer.repaint();
            } finally {
              globalThis._ccRepaintDepth--;
              const _dt = Date.now() - _t0;
              if (globalThis._ccWineDbg && _dt > 300) {
                console.log('[wine-slowrepaint]', _dt + 'ms', 'depth', globalThis._ccRepaintDepth);
              }
            }
            if (!globalThis._ccBltPresent) globalThis._ccBltPresent = 0;
            if (globalThis._ccBltPresent++ < 8) {
              console.log("[wine-blt] present mode 6", w, "x", bh, "hwnd", (dstHwnd >>> 0).toString(16));
            }
          } catch { /* */ }
        } else if (ctx.renderer.scheduleRepaint) {
          ctx.renderer.scheduleRepaint();
        }
      };
      if (globalThis.process && globalThis.process.env && globalThis.process.env.BLT_DBG) {
        if (!globalThis._bltDbg) globalThis._bltDbg = 0;
        const limit = parseInt(globalThis.process.env.BLT_DBG_LIMIT || '40', 10);
        if (globalThis._bltDbg++ < limit) {
          const sd = srcTarget && srcTarget.canvas ? `${srcTarget.canvas.width}x${srcTarget.canvas.height}+${srcTarget.ox},${srcTarget.oy}` : 'none';
          const dd = dstTarget && dstTarget.canvas ? `${dstTarget.canvas.width}x${dstTarget.canvas.height}+${dstTarget.ox},${dstTarget.oy}` : 'none';
          console.log(`[BLT] dst=${dstDC.toString(16)}(${isDstWindow?'win':'mem'}) src=${srcDC.toString(16)}(${isSrcWindow?'win':'mem'}) rop=${rop.toString(16)} dstT=${dstTarget?'Y':'N'} srcT=${srcTarget?'Y':'N'} dstC=${dd} srcC=${sd} src@${sx},${sy} dst@${dx},${dy} ${w}x${bh}`);
        }
      }

      // Clip to client rect when drawing to a client DC (not whole-window DC)
      if (isDstWindow && !_isWholeWindowDC(dstDC) && ctx.renderer) {
        const win = ctx.renderer.windows[dstHwnd];
        if (win && win.clientRect) {
          const cr = win.clientRect;
          // Clip left
          if (dx < 0) { sx -= dx; w += dx; dx = 0; }
          // Clip top
          if (dy < 0) { sy -= dy; bh += dy; dy = 0; }
          // Clip right
          if (dx + w > cr.w) { w = cr.w - dx; }
          // Clip bottom
          if (dy + bh > cr.h) { bh = cr.h - dy; }
          // Fully clipped
          if (w <= 0 || bh <= 0) return 1;
        }
      }
      // Clip to back-canvas bounds in canvas coords (ox+dx, oy+dy). Real GDI
      // silently clips dst to the surface; canvas getImageData throws on
      // out-of-bounds dims (e.g. Winamp vis emits w=0x26<<cl, exceeding 2GB).
      // Done in effective coords so child whole-window DCs (which translate
      // dx,dy by ox/oy into the parent back-canvas) clip correctly too.
      if (dstTarget && dstTarget.canvas) {
        const cw = dstTarget.canvas.width, ch = dstTarget.canvas.height;
        const ox = dstTarget.ox | 0, oy = dstTarget.oy | 0;
        let eX = ox + dx, eY = oy + dy;
        if (eX < 0) { sx -= eX; w += eX; dx -= eX; eX = 0; }
        if (eY < 0) { sy -= eY; bh += eY; dy -= eY; eY = 0; }
        if (eX + w > cw) w = cw - eX;
        if (eY + bh > ch) bh = ch - eY;
        if (w <= 0 || bh <= 0) return 1;
      }

      // Source-less ROPs: WHITENESS, BLACKNESS, PATCOPY, DSTINVERT
      if (rop === WHITENESS || rop === BLACKNESS || rop === PATCOPY || rop === DSTINVERT) {
        if (!dstTarget) return 1;
        if (rop === DSTINVERT) {
          // getImageData is unaffected by clip; only the put needs clipping.
          const imgData = dstTarget.ctx.getImageData(dstTarget.ox + dx, dstTarget.oy + dy, w, bh);
          for (let i = 0; i < imgData.data.length; i += 4) {
            imgData.data[i] = ~imgData.data[i] & 0xFF;
            imgData.data[i+1] = ~imgData.data[i+1] & 0xFF;
            imgData.data[i+2] = ~imgData.data[i+2] & 0xFF;
            imgData.data[i+3] = 255;
          }
          _drawWithClip(dstDC, (t) => {
            _clippedPut(t.ctx, imgData, t.ox + dx, t.oy + dy);
          });
        } else {
          let fr = 0, fg = 0, fb = 0;
          if (rop === WHITENESS) { fr = fg = fb = 255; }
          else if (rop === PATCOPY) {
            const dc = _getDcState(dstDC);
            const bc = dc.brushColor || 0;
            fr = bc & 0xFF; fg = (bc >> 8) & 0xFF; fb = (bc >> 16) & 0xFF;
          }
          _drawWithClip(dstDC, (t) => {
            t.ctx.fillStyle = `rgb(${fr},${fg},${fb})`;
            t.ctx.fillRect(t.ox + dx, t.oy + dy, w, bh);
          });
        }
        return 1;
      }

      if (!srcTarget || !dstTarget) return 1;

      // Native GDI clips the source rectangle too. Canvas getImageData()
      // throws when the requested source region overflows its bitmap, which
      // shows up in cards.dll's selected-card copy path.
      if (srcTarget && srcTarget.canvas) {
        const sw = srcTarget.canvas.width, sh = srcTarget.canvas.height;
        let eX = (srcTarget.ox | 0) + sx, eY = (srcTarget.oy | 0) + sy;
        if (eX < 0) { const d = -eX; sx += d; dx += d; w -= d; eX = 0; }
        if (eY < 0) { const d = -eY; sy += d; dy += d; bh -= d; eY = 0; }
        if (eX + w > sw) w = sw - eX;
        if (eY + bh > sh) bh = sh - eY;
        if (w <= 0 || bh <= 0) return 1;
      }

      // Check if destination is a monochrome bitmap — color→mono conversion needed
      const dstDCState = !isDstWindow ? _getDcState(dstDC) : null;
      const dstBmpObj = dstDCState && dstDCState.selectedBitmap ? _gdiObjects[dstDCState.selectedBitmap] : null;
      const dstIsMono = dstBmpObj && dstBmpObj.mono;

      // Check if source is monochrome — mono→color expansion needed
      const srcDCState2 = !isSrcWindow ? _getDcState(srcDC) : null;
      const srcBmpObj = srcDCState2 && srcDCState2.selectedBitmap ? _gdiObjects[srcDCState2.selectedBitmap] : null;
      const srcIsMono = srcBmpObj && srcBmpObj.mono;

      // Mono→color expansion: bit 0→dest text color, bit 1→dest bg color
      let monoTextR = 0, monoTextG = 0, monoTextB = 0;
      let monoBgcR = 255, monoBgcG = 255, monoBgcB = 255;
      // Foreground colour of the mono bitmap's palette (palette[0]).
      // Default black; overridden when the bitmap stores a non-black
      // foreground (e.g. hearts/diamonds cards use red).
      let monoFgR = 0, monoFgG = 0, monoFgB = 0;
      if (srcIsMono) {
        const ddc = _getDcState(dstDC);
        const tc = ddc.textColor !== undefined ? ddc.textColor : 0x000000;
        monoTextR = tc & 0xFF; monoTextG = (tc >> 8) & 0xFF; monoTextB = (tc >> 16) & 0xFF;
        const bc = ddc.bkColor !== undefined ? ddc.bkColor : 0xFFFFFF;
        monoBgcR = bc & 0xFF; monoBgcG = (bc >> 8) & 0xFF; monoBgcB = (bc >> 16) & 0xFF;
        if (srcBmpObj && srcBmpObj.monoFg) {
          monoFgR = srcBmpObj.monoFg.r; monoFgG = srcBmpObj.monoFg.g; monoFgB = srcBmpObj.monoFg.b;
        }
      }

      // SRCCOPY: use getImageData/putImageData to ensure opaque copy (no alpha compositing)
      if (rop === SRCCOPY) {
        const imgData = srcTarget.ctx.getImageData(srcTarget.ox + sx, srcTarget.oy + sy, w, bh);
        // DEBUG (temp, gap G3 diagnosis): Comic Chat's panel composite BitBlt
        // (mode 6, memDC → window) is the last hop between the correctly-
        // painted retained-panel memDC (verified via [wine-sdb-targetread])
        // and the visible black panel. Sample the SOURCE readback right here
        // (before any mono conversion) plus srcIsMono/dstIsMono, so a mono
        // misdetection or a stale/empty srcTarget read is visible directly.
        if (globalThis._ccWineDbg && _mm === 6) {
          if (!globalThis._cbBltCopyLogN) globalThis._cbBltCopyLogN = 0;
          if (globalThis._cbBltCopyLogN++ < 20) {
            const pick = (px, py) => {
              const di = (py * imgData.width + px) * 4;
              return [imgData.data[di], imgData.data[di + 1], imgData.data[di + 2], imgData.data[di + 3]];
            };
            console.log('[wine-blt-copy]', 'src', (srcDC >>> 0).toString(16), 'wh', w, bh,
              'srcIsMono', !!srcIsMono, 'dstIsMono', !!dstIsMono,
              'corners(tl,mid,br)', JSON.stringify([
                pick(0, 0),
                pick(imgData.width >> 1, imgData.height >> 1),
                pick(imgData.width - 1, imgData.height - 1),
              ]));
          }
        }
        if (srcIsMono && !dstIsMono) {
          for (let i = 0; i < imgData.data.length; i += 4) {
            const isBit0 = (imgData.data[i] === monoFgR && imgData.data[i+1] === monoFgG && imgData.data[i+2] === monoFgB);
            imgData.data[i]   = isBit0 ? monoTextR : monoBgcR;
            imgData.data[i+1] = isBit0 ? monoTextG : monoBgcG;
            imgData.data[i+2] = isBit0 ? monoTextB : monoBgcB;
            imgData.data[i+3] = 255;
          }
        } else if (dstIsMono) {
          // Color→mono conversion: src bg color → white, else → black
          const srcDCState = _getDcState(srcDC);
          const bgc = srcDCState.bkColor !== undefined ? srcDCState.bkColor : 0xFFFFFF;
          const bgR = bgc & 0xFF, bgG = (bgc >> 8) & 0xFF, bgB = (bgc >> 16) & 0xFF;
          for (let i = 0; i < imgData.data.length; i += 4) {
            const match = (imgData.data[i] === bgR && imgData.data[i+1] === bgG && imgData.data[i+2] === bgB);
            imgData.data[i] = imgData.data[i+1] = imgData.data[i+2] = match ? 255 : 0;
            imgData.data[i+3] = 255;
          }
        } else {
          // Win32 has no alpha — force all pixels opaque
          for (let i = 3; i < imgData.data.length; i += 4) imgData.data[i] = 255;
        }
        _drawWithClip(dstDC, (t) => {
          _clippedPut(t.ctx, imgData, t.ox + dx, t.oy + dy);
          // DEBUG (temp, gap G3 diagnosis): read back what actually landed on
          // the WINDOW canvas right after _clippedPut, at the same corners
          // [wine-blt-copy] sampled on the source side — pinpoints whether
          // _clippedPut/the clip region is what turns the copy black.
          if (globalThis._ccWineDbg && _mm === 6) {
            if (!globalThis._cbBltAfterLogN) globalThis._cbBltAfterLogN = 0;
            if (globalThis._cbBltAfterLogN++ < 20) {
              try {
                const rb = t.ctx.getImageData(t.ox + dx, t.oy + dy, Math.max(1, w), Math.max(1, bh));
                const pick = (px, py) => {
                  const di = (py * rb.width + px) * 4;
                  return [rb.data[di], rb.data[di + 1], rb.data[di + 2], rb.data[di + 3]];
                };
                console.log('[wine-blt-after]', 'dst', (dstDC >>> 0).toString(16), 'wh', w, bh,
                  'canvas', t.canvas ? `${t.canvas.width}x${t.canvas.height}` : 'none',
                  'corners(tl,mid,br)', JSON.stringify([
                    pick(0, 0),
                    pick(rb.width >> 1, rb.height >> 1),
                    pick(rb.width - 1, rb.height - 1),
                  ]));
              } catch (e) {
                console.log('[wine-blt-after] FAILED', String(e));
              }
            }
          }
        });
        presentDstWindow();
        return 1;
      }

      // Complex ROPs: pixel-level operation via getImageData
      const srcData = srcTarget.ctx.getImageData(srcTarget.ox + sx, srcTarget.oy + sy, w, bh);
      const dstData = dstTarget.ctx.getImageData(dstTarget.ox + dx, dstTarget.oy + dy, w, bh);
      // For mono destination: get source DC background color for thresholding
      let monoDstBgR = 255, monoDstBgG = 255, monoDstBgB = 255;
      if (dstIsMono) {
        const srcDCState = _getDcState(srcDC);
        const bgc = srcDCState.bkColor !== undefined ? srcDCState.bkColor : 0xFFFFFF;
        monoDstBgR = bgc & 0xFF; monoDstBgG = (bgc >> 8) & 0xFF; monoDstBgB = (bgc >> 16) & 0xFF;
      }
      for (let i = 0; i < srcData.data.length; i += 4) {
        let sr = srcData.data[i], sg = srcData.data[i+1], sb = srcData.data[i+2];
        // Mono→color expansion before ROP
        if (srcIsMono && !dstIsMono) {
          const isBit0 = (sr === monoFgR && sg === monoFgG && sb === monoFgB);
          sr = isBit0 ? monoTextR : monoBgcR;
          sg = isBit0 ? monoTextG : monoBgcG;
          sb = isBit0 ? monoTextB : monoBgcB;
        }
        let dr, dg, db;
        switch (rop) {
          case NOTSRCCOPY:
            dr = ~sr & 0xFF; dg = ~sg & 0xFF; db = ~sb & 0xFF; break;
          case SRCAND:
            dr = dstData.data[i] & sr; dg = dstData.data[i+1] & sg; db = dstData.data[i+2] & sb; break;
          case SRCPAINT:
            dr = dstData.data[i] | sr; dg = dstData.data[i+1] | sg; db = dstData.data[i+2] | sb; break;
          case SRCINVERT:
            dr = dstData.data[i] ^ sr; dg = dstData.data[i+1] ^ sg; db = dstData.data[i+2] ^ sb; break;
          case 0x00220326: // DSna: dst & ~src
            dr = dstData.data[i] & (~sr & 0xFF); dg = dstData.data[i+1] & (~sg & 0xFF); db = dstData.data[i+2] & (~sb & 0xFF); break;
          case 0x00440328: // SRCERASE / SDna: ~dst & src
            dr = (~dstData.data[i] & 0xFF) & sr; dg = (~dstData.data[i+1] & 0xFF) & sg; db = (~dstData.data[i+2] & 0xFF) & sb; break;
          case 0x001100A6: // NOTSRCERASE: ~(dst | src)
            dr = ~(dstData.data[i] | sr) & 0xFF; dg = ~(dstData.data[i+1] | sg) & 0xFF; db = ~(dstData.data[i+2] | sb) & 0xFF; break;
          case 0x00BB0226: // MERGEPAINT: dst | ~src
            dr = dstData.data[i] | (~sr & 0xFF); dg = dstData.data[i+1] | (~sg & 0xFF); db = dstData.data[i+2] | (~sb & 0xFF); break;
          default:
            dr = sr; dg = sg; db = sb; break;
        }
        if (dstIsMono) {
          const match = (sr === monoDstBgR && sg === monoDstBgG && sb === monoDstBgB);
          let mono = match ? 255 : 0;
          if (rop === NOTSRCCOPY) mono = mono ^ 255;
          dr = dg = db = mono;
        }
        dstData.data[i] = dr; dstData.data[i+1] = dg; dstData.data[i+2] = db;
        dstData.data[i+3] = 255;
      }
      _drawWithClip(dstDC, (t) => {
        _clippedPut(t.ctx, dstData, t.ox + dx, t.oy + dy);
      });
      presentDstWindow();
      return 1;
    },
    gdi_stretch_blt: (dstDC, dx, dy, dw, dh, srcDC, sx, sy, sw, sh, rop) => {
      // Logical → device (same MM_TWIPS / negative-extent path as BitBlt).
      const dstR = _logicalRectToDevice(dstDC, dx, dy, dw, dh);
      const srcR = _logicalRectToDevice(srcDC, sx, sy, sw, sh);
      const dUn = _unbakeOrg(dstDC, dstR.x, dstR.y);
      const sUn = _unbakeOrg(srcDC, srcR.x, srcR.y);
      dx = dUn.x;
      dy = dUn.y;
      dw = dstR.w;
      dh = dstR.h;
      sx = sUn.x;
      sy = sUn.y;
      sw = srcR.w;
      sh = srcR.h;
      // Win32 treats empty blits as a successful no-op. Canvas backends throw
      // on zero-sized ImageData, and CARDS.dll emits 0x0 setup blits before
      // its first real draw.
      if (dw <= 0 || dh <= 0 || sw <= 0 || sh <= 0) return 1;
      const SRCCOPY     = 0x00CC0020;
      const NOTSRCCOPY  = 0x00330008;
      const SRCAND      = 0x008800C6;
      const SRCPAINT    = 0x00EE0086;
      const SRCINVERT   = 0x00660046;
      const BLACKNESS   = 0x00000042;
      const WHITENESS   = 0x00FF0062;
      const DSTINVERT   = 0x00550009;

      const isSrcWindow = _isWindowDcAny(srcDC);
      const isDstWindow = _isWindowDcAny(dstDC);
      const dstHwnd = isDstWindow ? _hwndFromDcAny(dstDC) : 0;

      const srcTarget = _getDrawTarget(srcDC);
      const dstTarget = _getDrawTarget(dstDC);

      // Source-less ROPs
      if (rop === WHITENESS || rop === BLACKNESS || rop === DSTINVERT) {
        if (!dstTarget) return 1;
        if (rop === DSTINVERT) {
          const imgData = dstTarget.ctx.getImageData(dstTarget.ox + dx, dstTarget.oy + dy, dw, dh);
          for (let i = 0; i < imgData.data.length; i += 4) {
            imgData.data[i] = ~imgData.data[i] & 0xFF;
            imgData.data[i+1] = ~imgData.data[i+1] & 0xFF;
            imgData.data[i+2] = ~imgData.data[i+2] & 0xFF;
            imgData.data[i+3] = 255;
          }
          _drawWithClip(dstDC, (t) => {
            _clippedPut(t.ctx, imgData, t.ox + dx, t.oy + dy);
          });
        } else {
          _drawWithClip(dstDC, (t) => {
            t.ctx.fillStyle = rop === WHITENESS ? '#ffffff' : '#000000';
            t.ctx.fillRect(t.ox + dx, t.oy + dy, dw, dh);
          });
        }
        return 1;
      }

      if (!srcTarget || !dstTarget) return 1;

      // Mono→color expansion for source
      const sbSrcDC = !isSrcWindow ? _getDcState(srcDC) : null;
      const sbSrcBmp = sbSrcDC && sbSrcDC.selectedBitmap ? _gdiObjects[sbSrcDC.selectedBitmap] : null;
      const sbSrcMono = sbSrcBmp && sbSrcBmp.mono;
      let sbMtR = 0, sbMtG = 0, sbMtB = 0, sbMbR = 255, sbMbG = 255, sbMbB = 255;
      let sbFgR = 0, sbFgG = 0, sbFgB = 0;
      if (sbSrcMono) {
        const ddc = _getDcState(dstDC);
        const tc2 = ddc.textColor !== undefined ? ddc.textColor : 0x000000;
        sbMtR = tc2 & 0xFF; sbMtG = (tc2 >> 8) & 0xFF; sbMtB = (tc2 >> 16) & 0xFF;
        const bc2 = ddc.bkColor !== undefined ? ddc.bkColor : 0xFFFFFF;
        sbMbR = bc2 & 0xFF; sbMbG = (bc2 >> 8) & 0xFF; sbMbB = (bc2 >> 16) & 0xFF;
        if (sbSrcBmp && sbSrcBmp.monoFg) {
          sbFgR = sbSrcBmp.monoFg.r; sbFgG = sbSrcBmp.monoFg.g; sbFgB = sbSrcBmp.monoFg.b;
        }
      }

      // When src and dst sizes match, use getImageData for pixel-perfect copy
      if (sw === dw && sh === dh) {
        if (rop === SRCCOPY) {
          const imgData = srcTarget.ctx.getImageData(srcTarget.ox + sx, srcTarget.oy + sy, sw, sh);
          if (sbSrcMono) {
            for (let i = 0; i < imgData.data.length; i += 4) {
              const isBit0 = (imgData.data[i] === sbFgR && imgData.data[i+1] === sbFgG && imgData.data[i+2] === sbFgB);
              imgData.data[i] = isBit0 ? sbMtR : sbMbR;
              imgData.data[i+1] = isBit0 ? sbMtG : sbMbG;
              imgData.data[i+2] = isBit0 ? sbMtB : sbMbB;
              imgData.data[i+3] = 255;
            }
          } else {
            for (let i = 3; i < imgData.data.length; i += 4) imgData.data[i] = 255;
          }
          _drawWithClip(dstDC, (t) => {
            _clippedPut(t.ctx, imgData, t.ox + dx, t.oy + dy);
          });
          return 1;
        }
        // Complex ROPs at 1:1
        const srcData = srcTarget.ctx.getImageData(srcTarget.ox + sx, srcTarget.oy + sy, sw, sh);
        const dstData = dstTarget.ctx.getImageData(dstTarget.ox + dx, dstTarget.oy + dy, dw, dh);
        for (let i = 0; i < srcData.data.length; i += 4) {
          let sr = srcData.data[i], sg = srcData.data[i+1], sb = srcData.data[i+2];
          if (sbSrcMono) {
            const isBit0 = (sr === sbFgR && sg === sbFgG && sb === sbFgB);
            sr = isBit0 ? sbMtR : sbMbR; sg = isBit0 ? sbMtG : sbMbG; sb = isBit0 ? sbMtB : sbMbB;
          }
          switch (rop) {
            case NOTSRCCOPY: dstData.data[i]=~sr&0xFF; dstData.data[i+1]=~sg&0xFF; dstData.data[i+2]=~sb&0xFF; break;
            case SRCAND: dstData.data[i]&=sr; dstData.data[i+1]&=sg; dstData.data[i+2]&=sb; break;
            case SRCPAINT: dstData.data[i]|=sr; dstData.data[i+1]|=sg; dstData.data[i+2]|=sb; break;
            case SRCINVERT: dstData.data[i]^=sr; dstData.data[i+1]^=sg; dstData.data[i+2]^=sb; break;
            default: dstData.data[i]=sr; dstData.data[i+1]=sg; dstData.data[i+2]=sb; break;
          }
          dstData.data[i+3] = 255;
        }
        _drawWithClip(dstDC, (t) => {
          _clippedPut(t.ctx, dstData, t.ox + dx, t.oy + dy);
        });
        return 1;
      }

      // Scaled blit: scale source to temp canvas, then apply ROP
      const tmp = _createOffscreen(dw, dh);
      if (!tmp) return 1;
      const tc = tmp.getContext('2d', { willReadFrequently: true });
      tc.drawImage(srcTarget.canvas, srcTarget.ox + sx, srcTarget.oy + sy, sw, sh, 0, 0, dw, dh);

      if (rop === SRCCOPY) {
        const imgData = tc.getImageData(0, 0, dw, dh);
        if (sbSrcMono) {
          for (let i = 0; i < imgData.data.length; i += 4) {
            const isBit0 = (imgData.data[i] === sbFgR && imgData.data[i+1] === sbFgG && imgData.data[i+2] === sbFgB);
            imgData.data[i] = isBit0 ? sbMtR : sbMbR;
            imgData.data[i+1] = isBit0 ? sbMtG : sbMbG;
            imgData.data[i+2] = isBit0 ? sbMtB : sbMbB;
            imgData.data[i+3] = 255;
          }
        } else {
          for (let i = 3; i < imgData.data.length; i += 4) imgData.data[i] = 255;
        }
        _clippedPut(dstTarget.ctx, imgData, dstTarget.ox + dx, dstTarget.oy + dy);
        return 1;
      }

      // Scaled complex ROPs
      const srcData = tc.getImageData(0, 0, dw, dh);
      const dstData = dstTarget.ctx.getImageData(dstTarget.ox + dx, dstTarget.oy + dy, dw, dh);
      for (let i = 0; i < srcData.data.length; i += 4) {
        let sr = srcData.data[i], sg = srcData.data[i+1], sb = srcData.data[i+2];
        if (sbSrcMono) {
          const isBit0 = (sr === sbFgR && sg === sbFgG && sb === sbFgB);
          sr = isBit0 ? sbMtR : sbMbR; sg = isBit0 ? sbMtG : sbMbG; sb = isBit0 ? sbMtB : sbMbB;
        }
        switch (rop) {
          case NOTSRCCOPY: dstData.data[i]=~sr&0xFF; dstData.data[i+1]=~sg&0xFF; dstData.data[i+2]=~sb&0xFF; break;
          case SRCAND: dstData.data[i]&=sr; dstData.data[i+1]&=sg; dstData.data[i+2]&=sb; break;
          case SRCPAINT: dstData.data[i]|=sr; dstData.data[i+1]|=sg; dstData.data[i+2]|=sb; break;
          case SRCINVERT: dstData.data[i]^=sr; dstData.data[i+1]^=sg; dstData.data[i+2]^=sb; break;
          default: dstData.data[i]=sr; dstData.data[i+1]=sg; dstData.data[i+2]=sb; break;
        }
        dstData.data[i+3] = 255;
      }
      _drawWithClip(dstDC, (t) => {
        _clippedPut(t.ctx, dstData, t.ox + dx, t.oy + dy);
      });
      return 1;
    },
    gdi_scroll_window: (hwnd, dx, dy) => {
      if (!ctx.renderer) return 1;
      const win = ctx.renderer.windows[hwnd];
      if (!win) return 1;
      const topHwnd = _resolveTopHwnd(hwnd);
      const wc = ctx.renderer.getWindowCanvas(topHwnd);
      if (!wc) return 1;
      const cw = wc.canvas.width;
      const ch = wc.canvas.height;
      if (cw <= 0 || ch <= 0) return 1;
      const c = wc.ctx;
      const imgData = c.getImageData(0, 0, cw, ch);
      c.clearRect(0, 0, cw, ch);
      _clippedPut(c, imgData, dx, dy);
      // Fill exposed strips with white to avoid transparent gaps
      c.fillStyle = '#ffffff';
      if (dy > 0) c.fillRect(0, 0, cw, dy);           // top strip
      if (dy < 0) c.fillRect(0, ch + dy, cw, -dy);     // bottom strip
      if (dx > 0) c.fillRect(0, 0, dx, ch);            // left strip
      if (dx < 0) c.fillRect(cw + dx, 0, -dx, ch);    // right strip
      ctx.renderer.scheduleRepaint();
      return 1;
    },
    gdi_load_bitmap: (hInstance, resourceId) => {
      // Main EXE: walk RT_BITMAP in WAT via the rsrc_find_data_wa export
      // ($find_resource handles int IDs and guest string pointers). DLL
      // bitmaps still come from the per-module dllResources map that
      // host.js/test/run.js populates at DLL load time — WAT's resource
      // walker only knows about $rsrc_rva (the main EXE), so cards.dll
      // etc. can't go through it yet.
      let bytes = null;
      if (ctx.dllResources && ctx.dllResources[hInstance]) {
        bytes = ctx.dllResources[hInstance].bitmapBytes &&
                ctx.dllResources[hInstance].bitmapBytes[resourceId >>> 0];
      }
      if (!bytes) {
        const we = ctx.exports || (ctx.renderer && ctx.renderer.wasm && ctx.renderer.wasm.exports);
        if (!we || !we.rsrc_find_data_wa) return 0;
        const dataWa = we.rsrc_find_data_wa(2, resourceId >>> 0);
        if (!dataWa) return 0;
        const size = we.rsrc_last_size();
        bytes = new Uint8Array(ctx.getMemory(), dataWa, size);
      }
      const bmp = _dib.parseDIB(bytes);
      if (!bmp) return 0;
      const pixels = new Uint8Array(bmp.pixels);
      const canvas = _createOffscreen(bmp.w, bmp.h);
      if (canvas) {
        const bc = canvas.getContext('2d', { willReadFrequently: true });
        const imgData = bc.createImageData(bmp.w, bmp.h);
        imgData.data.set(pixels);
        bc.putImageData(imgData, 0, 0);
      }
      // LoadBitmap of a 1bpp DIB with the standard {black,white} palette
      // produces a monochrome DDB: at BitBlt time the two bit-values
      // expand to the destination DC's text/bg colors (mono→color
      // expansion). This lets apps use the same mask bitmap against
      // different surfaces with inverted text/bg to pre-AND masks into
      // color sprites (classic Win98 cartoon-screensaver trick).
      // 1bpp DIBs with a colored palette (e.g. cards.dll's diamond/heart
      // cards have palette[0]=red) are NOT masks — Win9x LoadBitmap
      // promotes them to color DDBs preserving the palette colors, so we
      // skip the mono flag and let SRCCOPY copy the canvas as-is.
      const isStdMono = (bmp.bpp === 1) && bmp.monoFg
        && bmp.monoFg.r === 0 && bmp.monoFg.g === 0 && bmp.monoFg.b === 0;
      return _gdiAlloc({ type: 'bitmap', w: bmp.w, h: bmp.h, pixels, canvas,
        bpp: bmp.bpp, indices: bmp.indices, paletteBGRA: bmp.paletteBGRA,
        mono: isStdMono, monoFg: bmp.monoFg });
    },
    gdi_get_object_w: (hObj) => {
      const obj = _gdiObjects[hObj];
      if (!obj || obj.type !== 'bitmap') return 0;
      return obj.w;
    },
    gdi_get_object_h: (hObj) => {
      const obj = _gdiObjects[hObj];
      if (!obj || obj.type !== 'bitmap') return 0;
      return obj.h;
    },

    // --- DC state setters ---
    gdi_set_text_color: (hdc, color) => {
      const dc = _getDcState(hdc);
      const prev = dc.textColor || 0;
      dc.textColor = color & 0xFFFFFF;
      return prev;
    },
    gdi_get_bk_color: (hdc) => {
      const dc = _getDcState(hdc);
      return dc.bkColor !== undefined ? dc.bkColor : 0xFFFFFF;
    },
    gdi_get_text_color: (hdc) => {
      const dc = _getDcState(hdc);
      return dc.textColor !== undefined ? dc.textColor : 0x000000;
    },
    gdi_set_bk_color: (hdc, color) => {
      const dc = _getDcState(hdc);
      const prev = dc.bkColor !== undefined ? dc.bkColor : 0xFFFFFF;
      dc.bkColor = color & 0xFFFFFF;
      return prev;
    },
    gdi_set_bk_mode: (hdc, mode) => {
      const dc = _getDcState(hdc);
      const prev = dc.bkMode || 2; // OPAQUE=2
      dc.bkMode = mode;
      return prev;
    },
    gdi_set_text_align: (hdc, fMode) => {
      const dc = _getDcState(hdc);
      const prev = dc.textAlign !== undefined ? dc.textAlign : 0; // default TA_LEFT|TA_TOP|TA_NOUPDATECP
      dc.textAlign = fMode >>> 0;
      return prev;
    },
    gdi_get_text_align: (hdc) => {
      const dc = _getDcState(hdc);
      return dc.textAlign !== undefined ? dc.textAlign : 0;
    },
    gdi_set_viewport_org: (hdc, x, y) => {
      const dc = _getDcState(hdc);
      dc.vpOrgX = x | 0;
      dc.vpOrgY = y | 0;
      return 0;
    },
    gdi_get_viewport_org_x: (hdc) => _getDcState(hdc).vpOrgX | 0,
    gdi_get_viewport_org_y: (hdc) => _getDcState(hdc).vpOrgY | 0,
    // Window origin: logical coord → device = logical - WindowOrg + ViewportOrg.
    // With MM_TEXT (1:1 extents) this is the only mapping piece we track.
    gdi_set_window_org: (hdc, x, y) => {
      const dc = _getDcState(hdc);
      dc.winOrgX = x | 0;
      dc.winOrgY = y | 0;
      return 0;
    },
    gdi_get_window_org_x: (hdc) => _getDcState(hdc).winOrgX | 0,
    gdi_get_window_org_y: (hdc) => _getDcState(hdc).winOrgY | 0,

    // Map mode + extents (Comic Chat PageView uses MM_TWIPS).
    gdi_set_map_mode: (hdc, mode) => {
      const dc = _getDcState(hdc);
      const prev = dc.mapMode != null ? dc.mapMode : 1;
      _applyMapModeDefaults(dc, mode | 0);
      if (!globalThis._ccMapLog) globalThis._ccMapLog = 0;
      if (globalThis._ccMapLog++ < 16) {
        console.log(
          "[wine-map]",
          "hdc",
          (hdc >>> 0).toString(16),
          "mode",
          mode,
          "prev",
          prev,
          "vp",
          dc.vpExtX,
          dc.vpExtY,
        );
      }
      return prev;
    },
    gdi_get_map_mode: (hdc) => {
      const dc = _getDcState(hdc);
      return dc.mapMode != null ? dc.mapMode : 1;
    },
    gdi_set_window_ext: (hdc, x, y) => {
      const dc = _getDcState(hdc);
      dc.winExtX = x | 0;
      dc.winExtY = y | 0;
      return 1;
    },
    gdi_set_viewport_ext: (hdc, x, y) => {
      const dc = _getDcState(hdc);
      dc.vpExtX = x | 0;
      dc.vpExtY = y | 0;
      return 1;
    },
    gdi_get_window_ext_x: (hdc) => _getDcState(hdc).winExtX || 1,
    gdi_get_window_ext_y: (hdc) => _getDcState(hdc).winExtY || 1,
    gdi_get_viewport_ext_x: (hdc) => {
      const dc = _getDcState(hdc);
      return dc.vpExtX != null ? dc.vpExtX : 1;
    },
    gdi_get_viewport_ext_y: (hdc) => {
      const dc = _getDcState(hdc);
      return dc.vpExtY != null ? dc.vpExtY : 1;
    },
    // Transform POINT array in place (guest wasm address).
    gdi_lp_to_dp: (hdc, ptsWA, count) => {
      const dc = _getDcState(hdc);
      const dv = new DataView(ctx.getMemory());
      for (let i = 0; i < count; i++) {
        const off = ptsWA + i * 8;
        const x = dv.getInt32(off, true);
        const y = dv.getInt32(off + 4, true);
        const p = _lpToDp(dc, x, y);
        dv.setInt32(off, p.x, true);
        dv.setInt32(off + 4, p.y, true);
      }
      return 1;
    },
    gdi_dp_to_lp: (hdc, ptsWA, count) => {
      const dc = _getDcState(hdc);
      const dv = new DataView(ctx.getMemory());
      const before = [];
      for (let i = 0; i < count; i++) {
        const off = ptsWA + i * 8;
        const x = dv.getInt32(off, true);
        const y = dv.getInt32(off + 4, true);
        before.push([x, y]);
        const p = _dpToLp(dc, x, y);
        dv.setInt32(off, p.x, true);
        dv.setInt32(off + 4, p.y, true);
      }
      if (!globalThis._ccDpLog) globalThis._ccDpLog = 0;
      if (globalThis._ccDpLog++ < 12) {
        const after = [];
        for (let i = 0; i < count; i++) {
          const off = ptsWA + i * 8;
          after.push([dv.getInt32(off, true), dv.getInt32(off + 4, true)]);
        }
        console.log(
          "[wine-dptolp]",
          "hdc",
          (hdc >>> 0).toString(16),
          "mode",
          dc.mapMode | 0,
          "in",
          JSON.stringify(before),
          "out",
          JSON.stringify(after),
        );
      }
      return 1;
    },

    gdi_text_out: (hdc, x, y, textPtr, nCount, isWide) => {
      return host.gdi_ext_text_out(hdc, x, y, 0, 0, textPtr, nCount, isWide, 0);
    },

    // ExtTextOutA/W — honors ETO_OPAQUE (0x2), ETO_CLIPPED (0x4), and lpDx[].
    // PuTTY's terminal paints every cell run with ETO_OPAQUE|ETO_CLIPPED and an
    // lpDx of font_width per glyph; ignoring those left blank cells at ~half
    // proportional-space width and a gray unpainted right half.
    gdi_ext_text_out: (hdc, x, y, options, rectPtr, textPtr, nCount, isWide, lpDxPtr) => {
      // TEMP cb.wine.treeDebug diagnostic (D-chrome round 2) — see
      // [wine-drawedge]/[wine-paintdc]: confirm whether the statusbar's pane
      // text ever reaches ExtTextOut at all (vs. the pane string staying
      // empty because SB_SETTEXTA never landed).
      if (globalThis._ccWineDbg) {
        const dbgHwnd = _hwndFromDC(hdc);
        const dbgWin = dbgHwnd && ctx.renderer && ctx.renderer.windows[dbgHwnd];
        if (dbgWin && /msctls_statusbar32|ToolbarWindow32/i.test(dbgWin.className || '')) {
          console.log(`[wine-texout] cls=${dbgWin.className} hwnd=${_hex(dbgHwnd)} xy=${x},${y} n=${nCount}`);
        }
      }
      const mem = new Uint8Array(ctx.getMemory());
      const dv = new DataView(ctx.getMemory());
      const chars = [];
      if (isWide) {
        for (let i = 0; i < nCount; i++) {
          const ch = dv.getUint16(textPtr + i * 2, true);
          chars.push(ch ? String.fromCharCode(ch) : ' ');
        }
      } else {
        for (let i = 0; i < nCount; i++) {
          const ch = mem[textPtr + i];
          chars.push(ch ? String.fromCharCode(ch) : ' ');
        }
      }
      const text = chars.join('');
      if (!globalThis._ccDrawLog) globalThis._ccDrawLog = 0;
      const _ccPanelDc = _getDcState(hdc).selectedBitmap === 0x400017;
      if ((globalThis._ccWineDbg && _ccPanelDc && globalThis._ccDrawLog++ < 400)) {
        const dcT = _getDcState(hdc);
        console.log('[wine-draw] ExtTextOut', (hdc>>>0).toString(16), x, y, 'opts', options,
          'text', JSON.stringify(text.slice(0, 40)), 'textColor', ((dcT.textColor|0)>>>0).toString(16));
      }
      // Text-draw tally (cb.wine.treeDebug): a wedged app that keeps drawing
      // the same string is in a fit/measure loop, not laying out content.
      if (globalThis._ccTextTally) {
        const k = `${(hdc >>> 0).toString(16)} ${x},${y} ${JSON.stringify(text.slice(0, 24))}`;
        globalThis._ccTextTally.set(k, (globalThis._ccTextTally.get(k) || 0) + 1);
        globalThis._ccTextTotal = (globalThis._ccTextTotal || 0) + 1;
        if (globalThis._ccTextTotal % 2000 === 0) {
          console.log('[wine-textloop]', globalThis._ccTextTotal, JSON.stringify(
            [...globalThis._ccTextTally.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6)));
          globalThis._ccTextTally = new Map();
        }
      }

      const dc = _getDcState(hdc);
      // MM_TWIPS (etc.): convert logical text origin (+ optional RECT) to the
      // MM_TEXT-relative coords that t.ox/t.oy expect.
      if ((dc.mapMode | 0) > 1) {
        const mapped = _lpToDp(dc, x, y);
        const pt = _unbakeOrg(hdc, mapped.x, mapped.y);
        x = pt.x;
        y = pt.y;
        if (rectPtr) {
          const r1 = _lpToDp(dc, dv.getInt32(rectPtr, true), dv.getInt32(rectPtr + 4, true));
          const r2 = _lpToDp(dc, dv.getInt32(rectPtr + 8, true), dv.getInt32(rectPtr + 12, true));
          const u1 = _unbakeOrg(hdc, Math.min(r1.x, r2.x), Math.min(r1.y, r2.y));
          const u2 = _unbakeOrg(hdc, Math.max(r1.x, r2.x), Math.max(r1.y, r2.y));
          dv.setInt32(rectPtr, u1.x, true);
          dv.setInt32(rectPtr + 4, u1.y, true);
          dv.setInt32(rectPtr + 8, u2.x, true);
          dv.setInt32(rectPtr + 12, u2.y, true);
        }
      }
      const textColor = dc.textColor || 0;
      const r = textColor & 0xFF, g = (textColor >> 8) & 0xFF, b = (textColor >> 16) & 0xFF;
      const bkMode = dc.bkMode || 2; // OPAQUE=2, TRANSPARENT=1
      const bkColor = dc.bkColor !== undefined ? dc.bkColor : 0xFFFFFF;
      const font = _resolveFont(hdc);
      const fontHeight = parseInt(font.match(/(\d+)px/)?.[1]) || 13;
      const ETO_OPAQUE = 0x0002;
      const ETO_CLIPPED = 0x0004;
      const opaque = (options & ETO_OPAQUE) !== 0;
      const clipped = (options & ETO_CLIPPED) !== 0 && rectPtr;

      // TA_* flags: horizontal (mask 6) → LEFT=0, RIGHT=2, CENTER=6;
      // vertical (mask 24) → TOP=0, BOTTOM=8, BASELINE=24.
      const ta = dc.textAlign | 0;
      const hAlign = ta & 6;
      const vAlign = ta & 24;
      const canvasAlign = hAlign === 2 ? 'right' : hAlign === 6 ? 'center' : 'left';
      const canvasBaseline = vAlign === 24 ? 'alphabetic' : vAlign === 8 ? 'bottom' : 'top';

      let rect = null;
      if (rectPtr) {
        rect = {
          left: dv.getInt32(rectPtr, true),
          top: dv.getInt32(rectPtr + 4, true),
          right: dv.getInt32(rectPtr + 8, true),
          bottom: dv.getInt32(rectPtr + 12, true),
        };
      }

      const drawText = (c, dx, dy, ox, oy) => {
        c.font = font;
        c.textAlign = 'left';
        c.textBaseline = canvasBaseline;

        // ETO_OPAQUE: fill the caller RECT (cell run) with bkColor — not the
        // measured glyph box (spaces under a proportional font are half-width).
        if (opaque && rect) {
          const br = bkColor & 0xFF, bg2 = (bkColor >> 8) & 0xFF, bb = (bkColor >> 16) & 0xFF;
          c.fillStyle = `rgb(${br},${bg2},${bb})`;
          c.fillRect(ox + rect.left, oy + rect.top,
            Math.max(0, rect.right - rect.left), Math.max(0, rect.bottom - rect.top));
        }

        if (clipped && rect) {
          c.save();
          c.beginPath();
          c.rect(ox + rect.left, oy + rect.top,
            Math.max(0, rect.right - rect.left), Math.max(0, rect.bottom - rect.top));
          c.clip();
        }

        c.fillStyle = `rgb(${r},${g},${b})`;
        if (lpDxPtr && chars.length) {
          // Per-glyph advances (INT array) — terminal cell grid.
          let cx = dx;
          for (let i = 0; i < chars.length; i++) {
            c.fillText(chars[i], cx, dy);
            cx += dv.getInt32(lpDxPtr + i * 4, true);
          }
        } else {
          // TextOut / ExtTextOut without lpDx: optional bkMode fill of glyph box.
          const tw = Math.round(c.measureText(text).width);
          let bgX = dx;
          if (hAlign === 2) bgX = dx - tw;
          else if (hAlign === 6) bgX = dx - (tw >> 1);
          let bgY = dy;
          if (vAlign === 8) bgY = dy - fontHeight;
          else if (vAlign === 24) bgY = dy - Math.round(fontHeight * 0.8);
          if (!opaque && bkMode === 2) {
            const br = bkColor & 0xFF, bg2 = (bkColor >> 8) & 0xFF, bb = (bkColor >> 16) & 0xFF;
            c.fillStyle = `rgb(${br},${bg2},${bb})`;
            c.fillRect(bgX, bgY, tw, fontHeight);
            c.fillStyle = `rgb(${r},${g},${b})`;
          }
          c.textAlign = canvasAlign;
          c.fillText(text, dx, dy);
          c.textAlign = 'left';
        }
        c.textBaseline = 'alphabetic';
        if (clipped && rect) c.restore();
      };

      _drawWithClip(hdc, (target) => {
        drawText(target.ctx, target.ox + x, target.oy + y, target.ox, target.oy);
      });
      return 1;
    },

    gdi_draw_text: (hdc, textPtr, nCount, rectWA, uFormat, isWide) => {
      const mem = new Uint8Array(ctx.getMemory());
      const dv = new DataView(ctx.getMemory());
      let text = '';
      if (isWide) {
        if (nCount === -1) {
          for (let i = 0; ; i++) {
            const ch = dv.getUint16(textPtr + i * 2, true);
            if (!ch) break;
            text += String.fromCharCode(ch);
          }
        } else {
          for (let i = 0; i < nCount; i++) text += String.fromCharCode(dv.getUint16(textPtr + i * 2, true));
        }
      } else {
        if (nCount === -1) {
          for (let i = 0; ; i++) {
            const ch = mem[textPtr + i];
            if (!ch) break;
            text += String.fromCharCode(ch);
          }
        } else {
          for (let i = 0; i < nCount; i++) text += String.fromCharCode(mem[textPtr + i]);
        }
      }

      // Default Win32 DrawText processes & as a mnemonic prefix (strip the
      // & and underline the next char). DT_NOPREFIX (0x800) disables it.
      // We strip here and remember the underline target so it can be drawn
      // after the text is laid out below. Matches the old _drawAccelText
      // behaviour previously hand-rolled by the JS menu painter.
      let _accelIdx = -1; // index *in stripped text* of the char to underline
      if (!(uFormat & 0x800) && text.indexOf('&') !== -1) {
        let stripped = '';
        for (let i = 0; i < text.length; i++) {
          if (text[i] === '&' && i + 1 < text.length) {
            if (text[i + 1] === '&') { stripped += '&'; i++; continue; }
            if (_accelIdx < 0) _accelIdx = stripped.length;
            stripped += text[i + 1];
            i++;
            continue;
          }
          stripped += text[i];
        }
        text = stripped;
      }

      const dc = _getDcState(hdc);
      const font = _resolveFont(hdc);
      const fontHeight = parseInt(font.match(/(\d+)px/)?.[1]) || 13;

      // Read rect from guest memory (4 * i32)
      // Important: read this before resolving the draw target. WAT geometry
      // exports may call host_get_window_rect using PAINT_SCRATCH, and many
      // control painters pass their DrawText RECT in that same scratch buffer.
      let left = dv.getInt32(rectWA, true);
      let top = dv.getInt32(rectWA + 4, true);
      let right = dv.getInt32(rectWA + 8, true);
      let bottom = dv.getInt32(rectWA + 12, true);

      const t = _getDrawTarget(hdc, 0);
      if (!t) return fontHeight;
      t.ctx.font = font;

      const rectW = right - left;

      // DT_WORDBREAK (0x10) without DT_SINGLELINE: split text into lines
      // that fit within rectW. Plain greedy word-wrap by spaces; long words
      // that don't fit get a line of their own (still clipped, matches GDI).
      const wantsWrap = (uFormat & 0x10) && !(uFormat & 0x20) && rectW > 0;
      let lines;
      if (wantsWrap) {
        lines = [];
        const paragraphs = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
        for (const para of paragraphs) {
          const words = para.split(' ');
          let cur = '';
          const maxChars = Math.max(1, Math.floor(rectW / 6));
          for (let wi = 0; wi < words.length; wi++) {
            const word = words[wi];
            const candidate = cur === '' ? word : cur + ' ' + word;
            if (Math.round(t.ctx.measureText(candidate).width) <= rectW && candidate.length <= maxChars) {
              cur = candidate;
            } else {
              if (cur !== '') lines.push(cur);
              cur = word;
            }
          }
          lines.push(cur);
        }
        if (lines.length === 0) lines = [''];
      } else {
        lines = [text];
      }

      const sampleMetrics = t.ctx.measureText(lines[0] || ' ');
      const ascent = Number.isFinite(sampleMetrics.actualBoundingBoxAscent) && sampleMetrics.actualBoundingBoxAscent > 0
        ? sampleMetrics.actualBoundingBoxAscent
        : Math.ceil(fontHeight * 0.8);
      const descent = Number.isFinite(sampleMetrics.actualBoundingBoxDescent) && sampleMetrics.actualBoundingBoxDescent >= 0
        ? sampleMetrics.actualBoundingBoxDescent
        : Math.max(2, fontHeight - ascent);
      const lineH = Math.max(fontHeight, Math.ceil(ascent + descent));
      const totalH = lineH * lines.length;

      if (uFormat & 0x400) { // DT_CALCRECT
        let maxW = 0;
        for (const ln of lines) maxW = Math.max(maxW, Math.round(t.ctx.measureText(ln).width));
        right = left + maxW;
        bottom = top + totalH;
        dv.setInt32(rectWA + 8, right, true);
        dv.setInt32(rectWA + 12, bottom, true);
        return totalH;
      }

      let yStart = top;
      // DT_VCENTER applies to single-line only; for word-wrap GDI ignores it.
      if (uFormat & 0x20) { // DT_SINGLELINE
        if (uFormat & 0x04) yStart = top + Math.floor((bottom - top - lineH) / 2); // DT_VCENTER
        else if (uFormat & 0x08) yStart = bottom - lineH; // DT_BOTTOM
      }

      const textColor = dc.textColor || 0;
      const r = textColor & 0xFF, g = (textColor >> 8) & 0xFF, b = (textColor >> 16) & 0xFF;
      const bkMode = dc.bkMode || 2;
      const bkColor = dc.bkColor !== undefined ? dc.bkColor : 0xFFFFFF;

      _drawWithClip(hdc, (tt) => {
        const c = tt.ctx;
        const clippedToRect = !(uFormat & 0x100); // DT_NOCLIP
        if (clippedToRect) {
          c.save();
          c.beginPath();
          c.rect(tt.ox + left, tt.oy + top, Math.max(0, right - left), Math.max(0, bottom - top));
          c.clip();
        }
        c.font = font;
        c.textBaseline = 'alphabetic';
        try {
          for (let li = 0; li < lines.length; li++) {
            const ln = lines[li];
            const lw = Math.round(c.measureText(ln).width);
            let lx = left;
            if (uFormat & 0x01) lx = left + (right - left - lw) / 2; // DT_CENTER
            else if (uFormat & 0x02) lx = right - lw; // DT_RIGHT
            const ly = yStart + li * lineH;
            if (bkMode === 2) { // OPAQUE
              const br = bkColor & 0xFF, bg2 = (bkColor >> 8) & 0xFF, bb = (bkColor >> 16) & 0xFF;
              c.fillStyle = `rgb(${br},${bg2},${bb})`;
              c.fillRect(tt.ox + lx, tt.oy + ly, lw, lineH);
            }
            c.fillStyle = `rgb(${r},${g},${b})`;
            c.fillText(ln, tt.ox + lx, tt.oy + ly + ascent);
            // Underline accelerator only if it lands on this line. _accelIdx
            // is in the original (pre-wrap) string; map it through line splits.
            if (_accelIdx >= 0 && li === 0 /* simple: only first line */ && !wantsWrap) {
              const ch = ln[_accelIdx];
              if (ch != null) {
                const prefixIncl = c.measureText(ln.substring(0, _accelIdx + 1)).width;
                const chWidth    = c.measureText(ch).width;
                const ux = tt.ox + lx + Math.round(prefixIncl - chWidth);
                const uw = Math.max(1, Math.round(chWidth));
                const uy = tt.oy + ly + Math.round(ascent) + 1;
                c.fillRect(ux, uy, uw, 1);
              }
            }
          }
        } finally {
          if (clippedToRect) c.restore();
        }
      });
      return totalH;
    },

    gdi_get_pixel: (hdc, x, y) => {
      const t = _getDrawTarget(hdc, 0);
      if (!t) return 0xFFFFFFFF; // CLR_INVALID
      const px = t.ox + x, py = t.oy + y;
      // Real GDI returns CLR_INVALID for out-of-bounds reads. node-canvas
      // returns transparent black (0) instead, which breaks bitmap edge-scan
      // loops (e.g. Winamp's button-strip parser at 0x40c180 that uses
      // GetPixel == -1 as the only loop exit condition).
      if (px < 0 || py < 0 || px >= t.canvas.width || py >= t.canvas.height) {
        return 0xFFFFFFFF;
      }
      try {
        const data = t.ctx.getImageData(px, py, 1, 1).data;
        return data[0] | (data[1] << 8) | (data[2] << 16);
      } catch (_) { return 0xFFFFFFFF; }
    },
    gdi_set_pixel: (hdc, x, y, color) => {
      const r = color & 0xFF, g = (color >> 8) & 0xFF, b = (color >> 16) & 0xFF;
      _drawWithClip(hdc, (t) => {
        t.ctx.fillStyle = `rgb(${r},${g},${b})`;
        t.ctx.fillRect(t.ox + x, t.oy + y, 1, 1);
      });
      return color;
    },
    gdi_get_di_bits: (hdc, hBitmap, startScan, numScans, bitsGA, bmiWA, colorUse) => {
      // GetDIBits: read pixel data from a device-dependent bitmap into a DIB buffer
      const bmp = _gdiObjects[hBitmap];
      if (!bmp || !bmp.canvas) {
        // If lpvBits is NULL (bitsGA=0), just fill in the BITMAPINFOHEADER
        if (!bitsGA && bmiWA) {
          const dv = new DataView(ctx.getMemory());
          // Fill with basic info — caller wants dimensions/format
          dv.setUint32(bmiWA, 40, true);     // biSize
          dv.setInt32(bmiWA + 4, 1, true);   // biWidth
          dv.setInt32(bmiWA + 8, 1, true);   // biHeight
          dv.setUint16(bmiWA + 12, 1, true); // biPlanes
          dv.setUint16(bmiWA + 14, 24, true);// biBitCount
          return 1;
        }
        return 0;
      }
      const mem = new Uint8Array(ctx.getMemory());
      const dv = new DataView(ctx.getMemory());
      const w = bmp.w, h = bmp.h;
      // If lpvBits is NULL, fill BITMAPINFOHEADER with bitmap dimensions.
      // Report the bitmap's true bpp so the caller (e.g. winamp's skin loader)
      // allocates the right buffer size and we can hand back palette indices
      // in the second pass.
      if (!bitsGA) {
        if (bmiWA) {
          const trueBpp = bmp.indices ? 8 : 24;
          dv.setUint32(bmiWA, 40, true);     // biSize
          dv.setInt32(bmiWA + 4, w, true);   // biWidth
          dv.setInt32(bmiWA + 8, h, true);   // biHeight (positive = bottom-up)
          dv.setUint16(bmiWA + 12, 1, true); // biPlanes
          dv.setUint16(bmiWA + 14, trueBpp, true);
          dv.setUint32(bmiWA + 16, 0, true); // biCompression = BI_RGB
          dv.setUint32(bmiWA + 20, 0, true); // biSizeImage
        }
        return h;
      }
      // Read the requested format from BITMAPINFOHEADER
      const biBitCount = bmiWA ? dv.getUint16(bmiWA + 14, true) : 24;
      const biHeight = bmiWA ? dv.getInt32(bmiWA + 8, true) : h;
      const topDown = biHeight < 0;
      const rowBytes = Math.ceil((w * biBitCount) / 32) * 4;
      const g2w = ctx.g2w || (addr => addr - 0x400000 + 0x12000);
      const dstBase = g2w(bitsGA);
      // Fast path for 8bpp source → 8bpp dest: copy palette indices verbatim
      // and write the BMP-format palette right after the BITMAPINFOHEADER.
      if (biBitCount === 8 && bmp.indices) {
        if (bmiWA && bmp.paletteBGRA) {
          const palOff = bmiWA + 40;
          mem.set(bmp.paletteBGRA, palOff);
        }
        for (let row = 0; row < numScans; row++) {
          const scanY = startScan + row;
          if (scanY >= h) break;
          const srcY = topDown ? scanY : (h - 1 - scanY);
          const dstOff = dstBase + row * rowBytes;
          for (let x = 0; x < w; x++) {
            mem[dstOff + x] = bmp.indices[srcY * w + x];
          }
        }
        return numScans;
      }
      // Generic path: read RGBA from canvas
      const bc = bmp.canvas.getContext('2d', { willReadFrequently: true });
      const imgData = bc.getImageData(0, 0, w, h);
      const src = imgData.data;
      for (let row = 0; row < numScans; row++) {
        const scanY = startScan + row;
        if (scanY >= h) break;
        // Bottom-up: scan 0 = bottom of image
        const srcY = topDown ? scanY : (h - 1 - scanY);
        const dstOff = dstBase + row * rowBytes;
        for (let x = 0; x < w; x++) {
          const si = (srcY * w + x) * 4;
          const r = src[si], g = src[si + 1], b = src[si + 2];
          if (biBitCount === 24) {
            mem[dstOff + x * 3] = b;
            mem[dstOff + x * 3 + 1] = g;
            mem[dstOff + x * 3 + 2] = r;
          } else if (biBitCount === 32) {
            mem[dstOff + x * 4] = b;
            mem[dstOff + x * 4 + 1] = g;
            mem[dstOff + x * 4 + 2] = r;
            mem[dstOff + x * 4 + 3] = 0;
          } else if (biBitCount === 8) {
            // Quantize to 8-bit (simple grayscale approximation)
            mem[dstOff + x] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
          }
        }
      }
      return numScans;
    },
    gdi_get_dib_color_table: (hdc, startIdx, numEntries, colorsGA) => {
      // GetDIBColorTable: read the palette of the DIB section selected into hdc.
      const dc = _getDcState(hdc);
      const bmpH = dc && dc.selectedBitmap;
      const bmp = bmpH ? _gdiObjects[bmpH] : null;
      if (!bmp || !bmp.paletteBGRA) return 0;
      const palLen = bmp.paletteBGRA.length / 4;
      const count = Math.min(numEntries, Math.max(0, palLen - startIdx));
      if (count <= 0) return 0;
      const mem = new Uint8Array(ctx.getMemory());
      const g2w = ctx.g2w || (addr => addr - 0x400000 + 0x12000);
      const dst = g2w(colorsGA);
      mem.set(bmp.paletteBGRA.subarray(startIdx * 4, (startIdx + count) * 4), dst);
      return count;
    },
    gdi_set_dib_bits: (hdc, hBitmap, startScan, numScans, bitsWA, bmiWA, colorUse) => {
      // SetDIBits: copy DIB pixel data into a device-dependent bitmap
      const bmp = _gdiObjects[hBitmap];
      if (!bmp || !bmp.canvas) return 0;
      const mem = new Uint8Array(ctx.getMemory());
      const dv = new DataView(ctx.getMemory());
      // Read BITMAPINFOHEADER
      const biSize = dv.getUint32(bmiWA, true);
      const biWidth = dv.getInt32(bmiWA + 4, true);
      const biHeight = dv.getInt32(bmiWA + 8, true);
      const biBitCount = dv.getUint16(bmiWA + 14, true);
      const biCompression = dv.getUint32(bmiWA + 16, true);
      const w = Math.abs(biWidth), h = Math.abs(biHeight);
      const topDown = biHeight < 0;
      // Read color table for indexed formats
      const palette = [];
      if (biBitCount <= 8) {
        const numColors = 1 << biBitCount;
        const palOff = bmiWA + biSize;
        for (let i = 0; i < numColors; i++) {
          const b = mem[palOff + i * 4], g = mem[palOff + i * 4 + 1], r = mem[palOff + i * 4 + 2];
          palette.push((r << 16) | (g << 8) | b);
        }
      }
      // Decode pixels
      const rowBytes = Math.ceil((w * biBitCount) / 32) * 4; // DWORD-aligned
      const pixels = new Uint8Array(w * numScans * 4);
      for (let row = 0; row < numScans; row++) {
        const srcRow = bitsWA + row * rowBytes;
        // DIB is bottom-up by default; row 0 in bits = bottom of image
        const destY = topDown ? (startScan + row) : (h - 1 - startScan - row);
        if (destY < 0 || destY >= bmp.h) continue;
        for (let x = 0; x < w && x < bmp.w; x++) {
          const di = (row * w + x) * 4;
          let r = 0, g = 0, b = 0;
          if (biBitCount === 1) {
            const bit = (mem[srcRow + (x >> 3)] >> (7 - (x & 7))) & 1;
            // `palette[bit] || fallback` is WRONG here: a legitimate black
            // (0x000000) palette entry is numerically 0, which JS treats as
            // falsy — so every bit=1 (black) pixel silently fell through to
            // the "no entry" fallback of 0xFFFFFF (WHITE), flipping every
            // black pixel of a 1bpp bitmap to white. Distinguish "no entry"
            // from "entry is black" with an explicit undefined check (see
            // Comic Chat's invisible avatar-preview figure, gap G3: tux.avb's
            // drawing bitmap is exactly this — palette[0]=white,
            // palette[1]=black, and every set bit rendered as white).
            const pc1 = palette[bit];
            const c = pc1 !== undefined ? pc1 : (bit ? 0xFFFFFF : 0);
            r = (c >> 16) & 0xFF; g = (c >> 8) & 0xFF; b = c & 0xFF;
          } else if (biBitCount === 4) {
            const nibble = (x & 1) ? (mem[srcRow + (x >> 1)] & 0xF) : ((mem[srcRow + (x >> 1)] >> 4) & 0xF);
            const c = palette[nibble] || 0;
            r = (c >> 16) & 0xFF; g = (c >> 8) & 0xFF; b = c & 0xFF;
          } else if (biBitCount === 8) {
            const c = palette[mem[srcRow + x]] || 0;
            r = (c >> 16) & 0xFF; g = (c >> 8) & 0xFF; b = c & 0xFF;
          } else if (biBitCount === 24) {
            const si = srcRow + x * 3;
            b = mem[si]; g = mem[si + 1]; r = mem[si + 2];
          } else if (biBitCount === 32) {
            const si = srcRow + x * 4;
            b = mem[si]; g = mem[si + 1]; r = mem[si + 2];
          }
          pixels[di] = r; pixels[di + 1] = g; pixels[di + 2] = b; pixels[di + 3] = 255;
        }
      }
      // Write to bitmap canvas
      const bc = bmp.canvas.getContext('2d', { willReadFrequently: true });
      const imgData = bc.createImageData(w, numScans);
      imgData.data.set(pixels);
      // Place at correct Y position — for bottom-up DIB, row 0 of bits maps to bottom
      const putY = topDown ? startScan : Math.max(0, h - startScan - numScans);
      bc.putImageData(imgData, 0, putY);
      return numScans;
    },
    gdi_set_dib_to_device: (hdc, xDest, yDest, w, h, xSrc, ySrc, startScan, cLines, bitsWA, bmiWA, colorUse) => {
      // Perf instrumentation: set `globalThis.PROF_SDI = true` in DevTools
      // (or PROF_SDI=1 env in node). Logs running stats every ~120 calls.
      const _profOn = (typeof globalThis !== 'undefined' && globalThis.PROF_SDI) || _env.PROF_SDI;
      const _t0 = _profOn ? performance.now() : 0;
      // SetDIBitsToDevice: draw DIB rectangle directly to DC
      const t = _getDrawTarget(hdc, 0);
      if (!t) { if (!globalThis._sdiNoTarget) { globalThis._sdiNoTarget = true; console.warn(`SetDIBitsToDevice: no draw target for hdc=0x${hdc.toString(16)}`); } return 0; }
      const mem = new Uint8Array(ctx.getMemory());
      const dv = new DataView(ctx.getMemory());
      const biWidth = dv.getInt32(bmiWA + 4, true);
      const biHeight = dv.getInt32(bmiWA + 8, true);
      const biBitCount = dv.getUint16(bmiWA + 14, true);
      const biSize = dv.getUint32(bmiWA, true);
      const biCompression = dv.getUint32(bmiWA + 16, true);
      const imgW = Math.abs(biWidth), imgH = Math.abs(biHeight);
      const topDown = biHeight < 0;
      if (!globalThis._sdiLogCount) globalThis._sdiLogCount = 0;
      if (globalThis._sdiLogCount++ < 3) console.log(`SetDIBitsToDevice: ${imgW}x${imgH} ${biBitCount}bpp topDown=${topDown} comp=${biCompression} dest=${xDest},${yDest} src=${xSrc},${ySrc} cLines=${cLines}`);
      // Palette: pack as ABGR u32 (little-endian RGBA in canvas ImageData).
      let pal32 = null;
      if (biBitCount <= 8) {
        const numColors = 1 << biBitCount;
        const palOff = bmiWA + biSize;
        pal32 = globalThis._sdiPalBuf || (globalThis._sdiPalBuf = new Uint32Array(256));
        for (let i = 0; i < numColors; i++) {
          const b = mem[palOff + i * 4], g = mem[palOff + i * 4 + 1], r = mem[palOff + i * 4 + 2];
          pal32[i] = 0xFF000000 | (b << 16) | (g << 8) | r;
        }
      }
      const rowBytes = Math.ceil((imgW * biBitCount) / 32) * 4;
      const need = w * h;
      let p32 = globalThis._sdiPixBuf32;
      if (!p32 || p32.length < need) {
        globalThis._sdiPixBuf = new Uint8ClampedArray(need * 4);
        p32 = globalThis._sdiPixBuf32 = new Uint32Array(globalThis._sdiPixBuf.buffer);
      }
      const rows = Math.min(cLines, h);
      // When the requested window lies entirely inside the source DIB
      // (the dx_present case: xSrc=ySrc=0, w=imgW), we can skip the per-pixel
      // bounds check. Saves a branch per pixel — big win for 307K-iter loops.
      const srcInBounds = (xSrc >= 0) && (xSrc + w <= imgW);
      // Fast paths by bpp. All write little-endian ABGR into p32.
      if (biBitCount === 8) {
        if (srcInBounds) {
          for (let row = 0; row < rows; row++) {
            const srcRow = bitsWA + (startScan + row) * rowBytes + xSrc;
            const destRow = topDown ? row : (h - 1 - row);
            const dstBase = destRow * w;
            for (let x = 0; x < w; x++) {
              p32[dstBase + x] = pal32[mem[srcRow + x]];
            }
          }
        } else {
          for (let row = 0; row < rows; row++) {
            const srcRow = bitsWA + (startScan + row) * rowBytes;
            const destRow = topDown ? row : (h - 1 - row);
            const dstBase = destRow * w;
            for (let x = 0; x < w; x++) {
              const sx = xSrc + x;
              if (sx < 0 || sx >= imgW) { p32[dstBase + x] = 0xFF000000; continue; }
              p32[dstBase + x] = pal32[mem[srcRow + sx]];
            }
          }
        }
      } else if (biBitCount === 16) {
        if (srcInBounds) {
          for (let row = 0; row < rows; row++) {
            const srcRow = bitsWA + (startScan + row) * rowBytes + xSrc * 2;
            const destRow = topDown ? row : (h - 1 - row);
            const dstBase = destRow * w;
            for (let x = 0; x < w; x++) {
              const si = srcRow + x * 2;
              const px = mem[si] | (mem[si + 1] << 8);
              const r = (px >> 11) << 3, g = ((px >> 5) & 0x3F) << 2, b = (px & 0x1F) << 3;
              p32[dstBase + x] = 0xFF000000 | (b << 16) | (g << 8) | r;
            }
          }
        } else {
          for (let row = 0; row < rows; row++) {
            const srcRow = bitsWA + (startScan + row) * rowBytes;
            const destRow = topDown ? row : (h - 1 - row);
            const dstBase = destRow * w;
            for (let x = 0; x < w; x++) {
              const sx = xSrc + x;
              if (sx < 0 || sx >= imgW) { p32[dstBase + x] = 0xFF000000; continue; }
              const si = srcRow + sx * 2;
              const px = mem[si] | (mem[si + 1] << 8);
              const r = (px >> 11) << 3, g = ((px >> 5) & 0x3F) << 2, b = (px & 0x1F) << 3;
              p32[dstBase + x] = 0xFF000000 | (b << 16) | (g << 8) | r;
            }
          }
        }
      } else if (biBitCount === 24) {
        if (srcInBounds) {
          for (let row = 0; row < rows; row++) {
            const srcRow = bitsWA + (startScan + row) * rowBytes + xSrc * 3;
            const destRow = topDown ? row : (h - 1 - row);
            const dstBase = destRow * w;
            for (let x = 0; x < w; x++) {
              const si = srcRow + x * 3;
              p32[dstBase + x] = 0xFF000000 | (mem[si] << 16) | (mem[si + 1] << 8) | mem[si + 2];
            }
          }
        } else {
          for (let row = 0; row < rows; row++) {
            const srcRow = bitsWA + (startScan + row) * rowBytes;
            const destRow = topDown ? row : (h - 1 - row);
            const dstBase = destRow * w;
            for (let x = 0; x < w; x++) {
              const sx = xSrc + x;
              if (sx < 0 || sx >= imgW) { p32[dstBase + x] = 0xFF000000; continue; }
              const si = srcRow + sx * 3;
              p32[dstBase + x] = 0xFF000000 | (mem[si] << 16) | (mem[si + 1] << 8) | mem[si + 2];
            }
          }
        }
      } else if (biBitCount === 32) {
        if (srcInBounds) {
          for (let row = 0; row < rows; row++) {
            const srcRow = bitsWA + (startScan + row) * rowBytes + xSrc * 4;
            const destRow = topDown ? row : (h - 1 - row);
            const dstBase = destRow * w;
            for (let x = 0; x < w; x++) {
              const si = srcRow + x * 4;
              p32[dstBase + x] = 0xFF000000 | (mem[si] << 16) | (mem[si + 1] << 8) | mem[si + 2];
            }
          }
        } else {
          for (let row = 0; row < rows; row++) {
            const srcRow = bitsWA + (startScan + row) * rowBytes;
            const destRow = topDown ? row : (h - 1 - row);
            const dstBase = destRow * w;
            for (let x = 0; x < w; x++) {
              const sx = xSrc + x;
              if (sx < 0 || sx >= imgW) { p32[dstBase + x] = 0xFF000000; continue; }
              const si = srcRow + sx * 4;
              p32[dstBase + x] = 0xFF000000 | (mem[si] << 16) | (mem[si + 1] << 8) | mem[si + 2];
            }
          }
        }
      } else {
        // Slow path: 1bpp / 4bpp
        for (let row = 0; row < rows; row++) {
          const srcRow = bitsWA + (startScan + row) * rowBytes;
          const destRow = topDown ? row : (h - 1 - row);
          const dstBase = destRow * w;
          for (let x = 0; x < w; x++) {
            const sx = xSrc + x;
            if (sx < 0 || sx >= imgW) { p32[dstBase + x] = 0xFF000000; continue; }
            let idx = 0;
            if (biBitCount === 1) idx = (mem[srcRow + (sx >> 3)] >> (7 - (sx & 7))) & 1;
            else if (biBitCount === 4) idx = (sx & 1) ? (mem[srcRow + (sx >> 1)] & 0xF) : ((mem[srcRow + (sx >> 1)] >> 4) & 0xF);
            p32[dstBase + x] = pal32[idx];
          }
        }
      }
      const _tLoop = _profOn ? performance.now() : 0;
      // Blit: if target ctx supports putImageData directly, skip the tmp-canvas bounce.
      const pixels = globalThis._sdiPixBuf;
      if (typeof t.ctx.putImageData === 'function') {
        const imgData = (need === w * h && globalThis._sdiImgDataCache && globalThis._sdiImgDataCache.w === w && globalThis._sdiImgDataCache.h === h)
          ? globalThis._sdiImgDataCache.img
          : (globalThis._sdiImgDataCache = { w, h, img: t.ctx.createImageData(w, h) }).img;
        imgData.data.set(pixels.subarray(0, w * h * 4));
        t.ctx.putImageData(imgData, t.ox + xDest, t.oy + yDest);
      } else {
        const tmpCanvas = _createOffscreen(w, h);
        if (tmpCanvas) {
          const tmpCtx = tmpCanvas.getContext('2d', { willReadFrequently: true });
          const imgData = tmpCtx.createImageData(w, h);
          imgData.data.set(pixels.subarray(0, w * h * 4));
          tmpCtx.putImageData(imgData, 0, 0);
          t.ctx.drawImage(tmpCanvas, t.ox + xDest, t.oy + yDest);
        }
      }
      if (_profOn) {
        const tEnd = performance.now();
        const dtLoop = _tLoop - _t0;
        const dtBlit = tEnd - _tLoop;
        const dtAll  = tEnd - _t0;
        const p = globalThis._sdiProf || (globalThis._sdiProf = {
          n: 0, loopSum: 0, blitSum: 0, max: 0,
          winN: 0, winLoop: 0, winBlit: 0, winMax: 0, winStart: tEnd,
        });
        p.n++; p.loopSum += dtLoop; p.blitSum += dtBlit;
        if (dtAll > p.max) p.max = dtAll;
        p.winN++; p.winLoop += dtLoop; p.winBlit += dtBlit;
        if (dtAll > p.winMax) p.winMax = dtAll;
        if (p.n % 120 === 0) {
          const wall = tEnd - p.winStart;
          const fps = wall > 0 ? (p.winN * 1000 / wall).toFixed(0) : '?';
          console.log(
            `[PROF sdi] n=${p.n} ${biBitCount}bpp ${w}x${h} ` +
            `last120 avg=${(p.winLoop / p.winN + p.winBlit / p.winN).toFixed(2)}ms ` +
            `(loop ${(p.winLoop / p.winN).toFixed(2)} + blit ${(p.winBlit / p.winN).toFixed(2)}) ` +
            `max=${p.winMax.toFixed(1)}ms present-rate=${fps}/s ` +
            `overall avg=${((p.loopSum + p.blitSum) / p.n).toFixed(2)}ms max=${p.max.toFixed(1)}ms`
          );
          p.winN = 0; p.winLoop = 0; p.winBlit = 0; p.winMax = 0; p.winStart = tEnd;
        }
      }
      return cLines;
    },
    gdi_stretch_dib_bits: (hdc, xDst, yDst, wDst, hDst, xSrc, ySrc, wSrc, hSrc, bitsWA, bmiWA, colorUse, rop) => {
      // Perf instrumentation: set `globalThis.PROF_SDB = true` in DevTools
      // (or PROF_SDB=1 env in node). Logs running stats every ~240 calls.
      const _profOn = (typeof globalThis !== 'undefined' && globalThis.PROF_SDB) || _env.PROF_SDB;
      const _t0 = _profOn ? performance.now() : 0;
      // StretchDIBits: render DIB rectangle to DC, with optional scaling
      if (!globalThis._sdbCount) globalThis._sdbCount = 0;
      if (globalThis._sdbCount++ < 3) console.log(`StretchDIBits hdc=0x${hdc.toString(16)} dst=${wDst}x${hDst} src=${wSrc}x${hSrc}`);
      // xDst/yDst/wDst/hDst are LOGICAL units (like every other GDI drawing
      // call) — under Comic Chat's MM_TWIPS panel DCs that's twips, not
      // pixels. This function used to treat them as device pixels directly,
      // so a ~150px panel-sized backdrop blit arrived as e.g. 2554×6010 and
      // tripped the "huge" bail below on every call — backdrop art never
      // painted (CBWoodringNormal panels stayed the black canvas fill).
      // Map through the same LP→DP the other GDI prims use (gdi_rectangle,
      // gdi_line_to, gdi_bitblt's dst rect) before sizing/painting anything.
      const dstMap = _mapRectLogical(hdc, xDst, yDst, xDst + wDst, yDst + hDst);
      // Comic Chat backdrop/figure blit sometimes passes twip-scale extents
      // (e.g. dst=2554x6010 for a src=167x393 bitmap — 2554/167≈15.3, the
      // twips-per-pixel-at-96dpi ratio) on a DC whose tracked mapMode is
      // still MM_TEXT/undefined — CreateCompatibleDC only snapshots the
      // parent's mode at creation time (see gdi_create_compat_dc), so a
      // SetMapMode(MM_TWIPS) the app issues afterward on a DIFFERENT handle
      // referring to the same DC slot, or a mode we simply never observed,
      // leaves _mapRectLogical treating these as identity device pixels.
      // Same "huge → probably twips, ÷15" fallback gdi_bitblt already uses
      // (see its "scale twips" branch) — without it the backdrop/figure
      // draw is silently dropped and every panel stays the black canvas
      // fill (no backdrop art, no character).
      let _adw = Math.round(dstMap.w), _adh = Math.round(dstMap.h);
      let _adx = dstMap.x, _ady = dstMap.y;
      if (_adw > 4096 || _adh > 4096) {
        if (_adw < 65536 && _adh < 65536) {
          const tw = Math.max(1, Math.round(_adw / 15));
          const th = Math.max(1, Math.round(_adh / 15));
          if (globalThis._sdbCount < 8) {
            console.warn('StretchDIBits: scale twips', _adw, 'x', _adh, '->', tw, 'x', th);
          }
          _adx = Math.round(_adx / 15);
          _ady = Math.round(_ady / 15);
          _adw = tw;
          _adh = th;
        } else {
          if (globalThis._sdbCount < 8) console.warn('StretchDIBits: skip huge', _adw, 'x', _adh, '(logical', wDst, 'x', hDst, ')');
          return 0;
        }
      }
      const t = _getDrawTarget(hdc, 0);
      if (!t) { if (globalThis._sdbCount < 5) console.warn('StretchDIBits: no draw target!'); return 0; }
      // ROP constants (mirrors gdi_bitblt's set). Comic Chat's CDIB::Draw()
      // composites avatar art with StretchDIBits(..., SRCAND) for the mask
      // then StretchDIBits(..., SRCPAINT) for the artwork — the classic
      // AND/PAINT masked-sprite technique. Ignoring rop here (as this used
      // to) makes BOTH blits behave as SRCCOPY: the mask overwrites the
      // background outright, then the artwork's own "transparent" area
      // (solid black by AND/PAINT convention, since OR-ing with black is a
      // no-op under the correct ROP) gets copied verbatim — producing solid
      // black rectangles where the sprite should be.
      const _ropVal = rop >>> 0;
      const SDB_SRCCOPY    = 0x00CC0020;
      const SDB_NOTSRCCOPY = 0x00330008;
      const SDB_SRCAND     = 0x008800C6;
      const SDB_SRCPAINT   = 0x00EE0086;
      const SDB_SRCINVERT  = 0x00660046;
      const SDB_BLACKNESS  = 0x00000042;
      const SDB_WHITENESS  = 0x00FF0062;
      const SDB_PATCOPY    = 0x00F00021;
      const SDB_DSTINVERT  = 0x00550009;
      if (globalThis._ccWineDbg) {
        if (!globalThis._sdbDbgN) globalThis._sdbDbgN = 0;
        if (globalThis._sdbDbgN++ < 400) {
          console.log('[wine-sdb]', 'hdc', hdc.toString(16), 'hwnd', (_hwndFromDC(hdc) >>> 0).toString(16),
            'dst', xDst, yDst, wDst, hDst,
            'src', xSrc, ySrc, wSrc, hSrc, 'bpp', new DataView(ctx.getMemory()).getUint16(bmiWA + 14, true),
            'rop', '0x' + _ropVal.toString(16),
            // gap G2 diagnosis: the RAW logical dst above says nothing about
            // where the pixels actually land — dump the LP→DP-mapped device
            // rect (_adx/_ady/_adw/_adh, computed above from dstMap) plus the
            // resolved draw-target canvas size/origin, so a call whose device
            // rect ends up narrower/offset from what the logical args imply
            // is visible directly in the log instead of inferred from pixels.
            'device', _adx, _ady, _adw, _adh,
            'target', t.canvas ? `${t.canvas.width}x${t.canvas.height}` : 'none', 'ox', t.ox, 'oy', t.oy);
        }
      }
      // Source-less ROPs never read the DIB — short-circuit before decoding it.
      if (_ropVal === SDB_WHITENESS || _ropVal === SDB_BLACKNESS || _ropVal === SDB_PATCOPY || _ropVal === SDB_DSTINVERT) {
        const dstW0 = Math.abs(wDst), dstH0 = Math.abs(hDst);
        if (dstW0 <= 0 || dstH0 <= 0) return 1;
        try {
          if (_ropVal === SDB_DSTINVERT) {
            const imgData = t.ctx.getImageData(t.ox + xDst, t.oy + yDst, dstW0, dstH0);
            for (let i = 0; i < imgData.data.length; i += 4) {
              imgData.data[i] = ~imgData.data[i] & 0xFF;
              imgData.data[i + 1] = ~imgData.data[i + 1] & 0xFF;
              imgData.data[i + 2] = ~imgData.data[i + 2] & 0xFF;
              imgData.data[i + 3] = 255;
            }
            _drawWithClip(hdc, (tt) => _clippedPut(tt.ctx, imgData, tt.ox + xDst, tt.oy + yDst));
          } else {
            let fr = 0, fg = 0, fb = 0;
            if (_ropVal === SDB_WHITENESS) { fr = fg = fb = 255; }
            else if (_ropVal === SDB_PATCOPY) {
              const dcs = _getDcState(hdc);
              const bc = dcs.brushColor || 0;
              fr = bc & 0xFF; fg = (bc >> 8) & 0xFF; fb = (bc >> 16) & 0xFF;
            }
            _drawWithClip(hdc, (tt) => {
              tt.ctx.fillStyle = `rgb(${fr},${fg},${fb})`;
              tt.ctx.fillRect(tt.ox + xDst, tt.oy + yDst, dstW0, dstH0);
            });
          }
        } catch (_) {}
        return dstH0;
      }
      const mem = new Uint8Array(ctx.getMemory());
      const dv = new DataView(ctx.getMemory());
      const biWidth = dv.getInt32(bmiWA + 4, true);
      const biHeight = dv.getInt32(bmiWA + 8, true);
      const biBitCount = dv.getUint16(bmiWA + 14, true);
      const biSize = dv.getUint32(bmiWA, true);
      const biCompression = dv.getUint32(bmiWA + 16, true);
      const imgW = Math.abs(biWidth), imgH = Math.abs(biHeight);
      const topDown = biHeight < 0;
      // DEBUG (temp, gap G2 diagnosis): Comic Chat's backdrop bitmaps are
      // BI_RLE4 on disk; CDIB::Load calls ConvertToNonRLE() which should
      // flip biCompression back to BI_RGB(0) and expand the bits in guest
      // memory before this ever draws. If it's still nonzero here, the
      // guest's RLE expansion never ran (or wrote back to a header we're
      // not reading), and the raw compressed stream is being misread as
      // packed pixel rows below.
      if (globalThis._ccWineDbg && biBitCount === 4) {
        if (!globalThis._sdbCompLogN) globalThis._sdbCompLogN = 0;
        if (globalThis._sdbCompLogN++ < 20) {
          const rowBytes4 = Math.ceil((imgW * 4) / 32) * 4;
          const memEarly = new Uint8Array(ctx.getMemory());
          const firstBytes = Array.from(memEarly.subarray(bitsWA, bitsWA + 32))
            .map((b) => b.toString(16).padStart(2, '0')).join(' ');
          console.log('[wine-sdb-comp]', 'imgW', imgW, 'imgH', imgH, 'biCompression', biCompression,
            'rowBytes', rowBytes4, 'bitsWA', '0x' + bitsWA.toString(16), 'first32', firstBytes);
        }
      }
      // Read palette for indexed color
      const palette = [];
      if (biBitCount <= 8) {
        const numColors = 1 << biBitCount;
        const palOff = bmiWA + biSize;
        if (colorUse === 1) {
          // DIB_PAL_COLORS: color table contains WORD indices into the selected palette.
          // SelectPalette mirrors the current palette index (0-3) at 0x6020 so we can
          // pick the right table here — pinball selects between several palettes per blit.
          let palIdx = dv.getUint32(0x6020, true);
          if (palIdx > 3) palIdx = 0;
          const palBase = 0x6040 + palIdx * 1024;
          for (let i = 0; i < numColors; i++) {
            const idx = dv.getUint16(palOff + i * 2, true);
            const r = mem[palBase + idx * 4], g = mem[palBase + idx * 4 + 1], b = mem[palBase + idx * 4 + 2];
            palette.push((r << 16) | (g << 8) | b);
          }
        } else {
          // DIB_RGB_COLORS: color table contains RGBQUAD entries
          for (let i = 0; i < numColors; i++) {
            const b = mem[palOff + i * 4], g = mem[palOff + i * 4 + 1], r = mem[palOff + i * 4 + 2];
            palette.push((r << 16) | (g << 8) | b);
          }
        }
      }
      // DEBUG (temp, gap G3 diagnosis): backdrop art (4bpp BI_RLE4-turned-
      // BI_RGB) renders as solid black except a narrow masked-figure strip.
      // The G2 round confirmed biCompression/decode bytes look sane and the
      // device rect fills the whole panel — dump the actual resolved
      // palette + colorUse so a wrong palOff/table read (not the index
      // bytes) is visible directly instead of inferred from screenshots.
      if (globalThis._ccWineDbg && biBitCount === 4) {
        if (!globalThis._sdbPalLogN) globalThis._sdbPalLogN = 0;
        if (globalThis._sdbPalLogN++ < 20) {
          console.log('[wine-sdb-pal]', 'colorUse', colorUse, 'biSize', biSize,
            'palette', palette.slice(0, 16).map((c) => c.toString(16).padStart(6, '0')));
        }
      }
      // Decode source region from DIB into pixel buffer (wSrc × hSrc)
      const sw = Math.abs(wSrc), sh = Math.abs(hSrc);
      const rowBytes = Math.ceil((imgW * biBitCount) / 32) * 4;
      const pixelBytes = sw * sh * 4;
      let pixels = globalThis._sdbPixBuf;
      if (!pixels || pixels.length < pixelBytes) {
        pixels = globalThis._sdbPixBuf = new Uint8Array(pixelBytes);
      }
      pixels.fill(0, 0, pixelBytes);
      for (let row = 0; row < sh; row++) {
        // Source row in the DIB bitmap data
        // For bottom-up DIBs, MSDN specifies ySrc is measured from the
        // BOTTOM-LEFT corner of the bitmap. So the source rect spans bitmap
        // data rows ySrc..ySrc+sh-1, where row 0 of the data is the bottom
        // visual row. Output row 0 (top of dst) corresponds to data row
        // ySrc+sh-1; output row sh-1 (bottom of dst) corresponds to ySrc.
        // Pinball relies on this — it computes ySrc = bitmap.height - dstY -
        // rectH and would render to the wrong rows under top-relative ySrc.
        const srcRowIdx = topDown ? (ySrc + row) : (ySrc + sh - 1 - row);
        if (srcRowIdx < 0 || srcRowIdx >= imgH) continue;
        const srcRow = bitsWA + srcRowIdx * rowBytes;
        for (let x = 0; x < sw; x++) {
          const sx = xSrc + x;
          if (sx < 0 || sx >= imgW) continue;
          const di = (row * sw + x) * 4;
          let r = 0, g = 0, b = 0;
          if (biBitCount === 1) {
            const bit = (mem[srcRow + (sx >> 3)] >> (7 - (sx & 7))) & 1;
            // See the matching comment in gdi_set_dib_bits above — `||` treats
            // a legitimate black (0) palette entry as missing and substitutes
            // white, flipping every black pixel of a 1bpp StretchDIBits source
            // to white (Comic Chat gap G3: this is the path CDIB::Draw's
            // masked-sprite blit rides — SRCAND on tux.avb's 167x393 1bpp
            // drawing bitmap decoded 0 black pixels out of 65631 before this
            // fix, even though the on-disk bits are ~39% set).
            const pc1 = palette[bit];
            const c = pc1 !== undefined ? pc1 : (bit ? 0xFFFFFF : 0);
            r = (c >> 16) & 0xFF; g = (c >> 8) & 0xFF; b = c & 0xFF;
          } else if (biBitCount === 4) {
            const nibble = (sx & 1) ? (mem[srcRow + (sx >> 1)] & 0xF) : ((mem[srcRow + (sx >> 1)] >> 4) & 0xF);
            const c = palette[nibble] || 0;
            r = (c >> 16) & 0xFF; g = (c >> 8) & 0xFF; b = c & 0xFF;
          } else if (biBitCount === 8) {
            const c = palette[mem[srcRow + sx]] || 0;
            r = (c >> 16) & 0xFF; g = (c >> 8) & 0xFF; b = c & 0xFF;
          } else if (biBitCount === 16) {
            const si = srcRow + sx * 2;
            const px = mem[si] | (mem[si + 1] << 8);
            r = (px >> 11) << 3; g = ((px >> 5) & 0x3F) << 2; b = (px & 0x1F) << 3;
          } else if (biBitCount === 24) {
            const si = srcRow + sx * 3;
            b = mem[si]; g = mem[si + 1]; r = mem[si + 2];
          } else if (biBitCount === 32) {
            const si = srcRow + sx * 4;
            b = mem[si]; g = mem[si + 1]; r = mem[si + 2];
          }
          pixels[di] = r; pixels[di + 1] = g; pixels[di + 2] = b; pixels[di + 3] = 255;
        }
      }
      if (globalThis._ccWineDbg && biBitCount === 1) {
        if (!globalThis._sdbRawHistN) globalThis._sdbRawHistN = 0;
        if (globalThis._sdbRawHistN++ < 20) {
          let blackN = 0, whiteN = 0;
          for (let i = 0; i < sw * sh; i++) { if (pixels[i * 4] < 32) blackN++; else whiteN++; }
          const rawBytes = Array.from(mem.subarray(bitsWA, bitsWA + 32)).map((b) => b.toString(16).padStart(2, '0')).join(' ');
          console.log('[wine-sdb-rawhist]', 'bits', '0x' + bitsWA.toString(16), 'imgW', imgW, 'imgH', imgH,
            'src', sw + 'x' + sh, 'black/white', blackN, whiteN, 'first32', rawBytes);
        }
      }
      // DEBUG (temp, gap G3 diagnosis): after decode, histogram the actual
      // resolved RGB values for the backdrop's 4bpp draw — distinguishes
      // "decode produced near-black RGB" (palette/index bug) from "decode
      // produced real colors but they never reach the canvas" (compositing
      // bug downstream of this point).
      if (globalThis._ccWineDbg && biBitCount === 4) {
        if (!globalThis._sdbRgbHistN) globalThis._sdbRgbHistN = 0;
        if (globalThis._sdbRgbHistN++ < 20) {
          let darkN = 0, n = sw * sh;
          let sumR = 0, sumG = 0, sumB = 0;
          const corners = [];
          for (let i = 0; i < n; i++) {
            const r = pixels[i * 4], g = pixels[i * 4 + 1], b = pixels[i * 4 + 2];
            sumR += r; sumG += g; sumB += b;
            if (r < 16 && g < 16 && b < 16) darkN++;
          }
          for (const [cx, cy] of [[0, 0], [sw >> 1, sh >> 1], [sw - 1, sh - 1]]) {
            const di = (cy * sw + cx) * 4;
            corners.push([pixels[di], pixels[di + 1], pixels[di + 2]]);
          }
          console.log('[wine-sdb-rgbhist]', 'src', sw + 'x' + sh, 'n', n, 'dark(<16,<16,<16)', darkN,
            'avgRGB', (sumR / n).toFixed(1), (sumG / n).toFixed(1), (sumB / n).toFixed(1),
            'corners(tl,mid,br)', JSON.stringify(corners));
        }
      }
      const _tDecode = _profOn ? performance.now() : 0;
      try {
        if (typeof process !== 'undefined' && process.env && process.env.SDB_DEBUG && globalThis._sdbCount <= 12) console.log(`[sdb #${globalThis._sdbCount}] bmi=0x${bmiWA.toString(16)} bits=0x${bitsWA.toString(16)} biW=${biWidth} biH=${biHeight} bpp=${biBitCount} rowBytes=${rowBytes} src=(${xSrc},${ySrc} ${sw}x${sh}) dst=(${xDst},${yDst} ${wDst}x${hDst}) → device(${dstMap.x},${dstMap.y} ${_adw}x${_adh}) rop=0x${_ropVal.toString(16)}`);
        // dstW/dstH/xDst/yDst below use the LP→DP-mapped (twips-corrected)
        // _adw/_adh/_adx/_ady, not the raw logical args — see the mapping
        // above (a huge twips-scale dest rect must be corrected the SAME way
        // for every ROP, not just the SRCCOPY fast path).
        const dstW = _adw, dstH = _adh;
        if (_ropVal === SDB_SRCCOPY) {
          let drew = false;
          const dcForClip = _getDcState(hdc);
          if (!dcForClip.clipRgn && sw === dstW && sh === dstH && typeof t.ctx.putImageData === 'function') {
            const cacheKey = `${sw}x${sh}`;
            const imgMap = globalThis._sdbImageDataCache || (globalThis._sdbImageDataCache = new Map());
            let imgData = imgMap.get(cacheKey);
            if (!imgData) {
              imgData = t.ctx.createImageData(sw, sh);
              imgMap.set(cacheKey, imgData);
            }
            imgData.data.set(pixels.subarray(0, pixelBytes));
            t.ctx.putImageData(imgData, t.ox + _adx, t.oy + _ady);
            drew = true;
          }
          if (!drew) {
            const cacheKey = `${sw}x${sh}`;
            const cacheMap = globalThis._sdbCanvasCache || (globalThis._sdbCanvasCache = new Map());
            let cache = cacheMap.get(cacheKey);
            if (!cache) {
              const tmpCanvas = _createOffscreen(sw, sh);
              cache = {
                w: sw, h: sh,
                canvas: tmpCanvas,
                ctx: tmpCanvas.getContext('2d', { willReadFrequently: true }),
                imgData: null,
              };
              cache.imgData = cache.ctx.createImageData(sw, sh);
              cacheMap.set(cacheKey, cache);
            }
            const { canvas: tmpCanvas, ctx: tmpCtx, imgData } = cache;
            imgData.data.set(pixels.subarray(0, pixelBytes));
            tmpCtx.putImageData(imgData, 0, 0);
            t.ctx.drawImage(tmpCanvas, 0, 0, sw, sh, t.ox + _adx, t.oy + _ady, dstW, dstH);
            // DEBUG (temp, gap G3 diagnosis): read back what actually landed
            // on the TARGET canvas after the scaled drawImage, at the same
            // logical points the rgbhist log samples on the SOURCE side —
            // isolates "drawImage drew nothing/black" from "source decode
            // itself was already black".
            if (globalThis._ccWineDbg && biBitCount === 4) {
              if (!globalThis._sdbTargetReadN) globalThis._sdbTargetReadN = 0;
              if (globalThis._sdbTargetReadN++ < 20) {
                try {
                  const rb = t.ctx.getImageData(t.ox + _adx, t.oy + _ady, Math.max(1, dstW), Math.max(1, dstH));
                  const pick = (px, py) => {
                    const di = (py * rb.width + px) * 4;
                    return [rb.data[di], rb.data[di + 1], rb.data[di + 2], rb.data[di + 3]];
                  };
                  console.log('[wine-sdb-targetread]', 'dstWH', dstW, dstH, 'canvas', t.canvas ? `${t.canvas.width}x${t.canvas.height}` : 'none',
                    'corners(tl,mid,br)', JSON.stringify([
                      pick(0, 0),
                      pick(rb.width >> 1, rb.height >> 1),
                      pick(rb.width - 1, rb.height - 1),
                    ]));
                } catch (e) {
                  console.log('[wine-sdb-targetread] FAILED', String(e));
                }
              }
            }
          }
        } else {
          // Complex ROP (SRCAND/SRCPAINT/SRCINVERT/NOTSRCCOPY/…): scale the
          // decoded source pixels to dest size (if StretchDIBits is asked to
          // resample), then combine with the current destination pixels per
          // the ROP formula — same pixel math as gdi_bitblt's complex-ROP path.
          let srcPixels;
          if (sw === dstW && sh === dstH) {
            srcPixels = pixels;
          } else if (dstW > 0 && dstH > 0) {
            // Reuse the SAME size-keyed canvas cache the SRCCOPY path uses for
            // the source-sized scratch canvas — creating a fresh OffscreenCanvas
            // (and especially a fresh 2D context) per call was measured at
            // 20s+ for a single masked avatar-preview blit (167x393→39x93,
            // SRCAND) once this path started actually running instead of being
            // ignored. A second size-keyed cache holds the dest-sized (scaled)
            // readback canvas.
            const srcCacheKey = `${sw}x${sh}`;
            const srcCacheMap = globalThis._sdbCanvasCache || (globalThis._sdbCanvasCache = new Map());
            let srcCache = srcCacheMap.get(srcCacheKey);
            if (!srcCache) {
              const tmpCanvas = _createOffscreen(sw, sh);
              srcCache = {
                w: sw, h: sh,
                canvas: tmpCanvas,
                ctx: tmpCanvas.getContext('2d', { willReadFrequently: true }),
                imgData: null,
              };
              srcCache.imgData = srcCache.ctx.createImageData(sw, sh);
              srcCacheMap.set(srcCacheKey, srcCache);
            }
            srcCache.imgData.data.set(pixels.subarray(0, pixelBytes));
            srcCache.ctx.putImageData(srcCache.imgData, 0, 0);

            const dstCacheKey = `${dstW}x${dstH}`;
            const dstCacheMap = globalThis._sdbScaledCanvasCache || (globalThis._sdbScaledCanvasCache = new Map());
            let dstCache = dstCacheMap.get(dstCacheKey);
            if (!dstCache) {
              const tmpDst = _createOffscreen(dstW, dstH);
              dstCache = { canvas: tmpDst, ctx: tmpDst.getContext('2d', { willReadFrequently: true }) };
              dstCacheMap.set(dstCacheKey, dstCache);
            }
            dstCache.ctx.clearRect(0, 0, dstW, dstH);
            dstCache.ctx.drawImage(srcCache.canvas, 0, 0, sw, sh, 0, 0, dstW, dstH);
            srcPixels = dstCache.ctx.getImageData(0, 0, dstW, dstH).data;
          }
          if (srcPixels && dstW > 0 && dstH > 0) {
            // Clamp against the dest canvas bounds so getImageData can't throw.
            let cx = _adx, cy = _ady, cw = dstW, ch = dstH, sxOff = 0, syOff = 0;
            const cw0 = t.canvas.width, ch0 = t.canvas.height;
            let eX = t.ox + cx, eY = t.oy + cy;
            if (eX < 0) { sxOff -= eX; cw += eX; cx -= eX; eX = 0; }
            if (eY < 0) { syOff -= eY; ch += eY; cy -= eY; eY = 0; }
            if (eX + cw > cw0) cw = cw0 - eX;
            if (eY + ch > ch0) ch = ch0 - eY;
            if (cw > 0 && ch > 0) {
              const dstData = t.ctx.getImageData(t.ox + cx, t.oy + cy, cw, ch);
              for (let row = 0; row < ch; row++) {
                for (let col = 0; col < cw; col++) {
                  const srcIdx = ((row + syOff) * dstW + (col + sxOff)) * 4;
                  const di = (row * cw + col) * 4;
                  const sr = srcPixels[srcIdx], sg = srcPixels[srcIdx + 1], sb = srcPixels[srcIdx + 2];
                  const dr0 = dstData.data[di], dg0 = dstData.data[di + 1], db0 = dstData.data[di + 2];
                  let dr, dg, db;
                  switch (_ropVal) {
                    case SDB_NOTSRCCOPY: dr = ~sr & 0xFF; dg = ~sg & 0xFF; db = ~sb & 0xFF; break;
                    case SDB_SRCAND:     dr = dr0 & sr; dg = dg0 & sg; db = db0 & sb; break;
                    case SDB_SRCPAINT:   dr = dr0 | sr; dg = dg0 | sg; db = db0 | sb; break;
                    case SDB_SRCINVERT:  dr = dr0 ^ sr; dg = dg0 ^ sg; db = db0 ^ sb; break;
                    case 0x00220326: dr = dr0 & (~sr & 0xFF); dg = dg0 & (~sg & 0xFF); db = db0 & (~sb & 0xFF); break; // DSna: dst & ~src
                    case 0x00440328: dr = (~dr0 & 0xFF) & sr; dg = (~dg0 & 0xFF) & sg; db = (~db0 & 0xFF) & sb; break; // SRCERASE/SDna: ~dst & src
                    case 0x001100A6: dr = ~(dr0 | sr) & 0xFF; dg = ~(dg0 | sg) & 0xFF; db = ~(db0 | sb) & 0xFF; break; // NOTSRCERASE
                    case 0x00BB0226: dr = dr0 | (~sr & 0xFF); dg = dg0 | (~sg & 0xFF); db = db0 | (~sb & 0xFF); break; // MERGEPAINT
                    default: dr = sr; dg = sg; db = sb; break;
                  }
                  dstData.data[di] = dr; dstData.data[di + 1] = dg; dstData.data[di + 2] = db;
                  dstData.data[di + 3] = 255;
                }
              }
              if (globalThis._ccWineDbg) {
                if (!globalThis._sdbHistN) globalThis._sdbHistN = 0;
                if (globalThis._sdbHistN++ < 20) {
                  let blackSrc = 0, whiteSrc = 0, otherSrc = 0, blackDst = 0, whiteDst = 0, otherDst = 0;
                  for (let row = 0; row < ch; row++) {
                    for (let col = 0; col < cw; col++) {
                      const srcIdx = ((row + syOff) * dstW + (col + sxOff)) * 4;
                      const di = (row * cw + col) * 4;
                      const sv = srcPixels[srcIdx];
                      if (sv < 32) blackSrc++; else if (sv > 223) whiteSrc++; else otherSrc++;
                      const dv = dstData.data[di];
                      if (dv < 32) blackDst++; else if (dv > 223) whiteDst++; else otherDst++;
                    }
                  }
                  console.log('[wine-sdb-hist]', 'rop', '0x' + _ropVal.toString(16), cw + 'x' + ch,
                    'src(black/white/other)', blackSrc, whiteSrc, otherSrc,
                    'dst-after(black/white/other)', blackDst, whiteDst, otherDst);
                }
              }
              _drawWithClip(hdc, (tt) => _clippedPut(tt.ctx, dstData, tt.ox + cx, tt.oy + cy));
            }
          }
        }
      } catch (e) {
        if (typeof process !== 'undefined' && process.env && process.env.SDB_DEBUG) console.log('[sdb] err', e.message);
        // The complex-ROP branch above can throw (e.g. getImageData on an
        // unexpected canvas state) and this used to be silently swallowed
        // in-browser (process.env never exists there) — the exact kind of
        // "second call vanished" mystery this app's masked-sprite compositing
        // hit. Always surface it under the same debug flag as [wine-sdb].
        if (globalThis._ccWineDbg) console.error('[wine-sdb-err]', 'rop', '0x' + _ropVal.toString(16), e && e.message ? e.message : e);
      }
      if (_profOn) {
        const tEnd = performance.now();
        const dtDecode = _tDecode - _t0;
        const dtDraw = tEnd - _tDecode;
        const dtAll = tEnd - _t0;
        const p = globalThis._sdbProf || (globalThis._sdbProf = {
          n: 0, decodeSum: 0, drawSum: 0, max: 0,
          winN: 0, winDecode: 0, winDraw: 0, winMax: 0, winStart: tEnd,
        });
        p.n++; p.decodeSum += dtDecode; p.drawSum += dtDraw;
        if (dtAll > p.max) p.max = dtAll;
        p.winN++; p.winDecode += dtDecode; p.winDraw += dtDraw;
        if (dtAll > p.winMax) p.winMax = dtAll;
        if (p.n % 240 === 0) {
          const wall = tEnd - p.winStart;
          const rate = wall > 0 ? (p.winN * 1000 / wall).toFixed(0) : '?';
          console.log(
            `[PROF sdb] n=${p.n} ${biBitCount}bpp ${sw}x${sh}->${Math.abs(wDst)}x${Math.abs(hDst)} ` +
            `last240 avg=${((p.winDecode + p.winDraw) / p.winN).toFixed(2)}ms ` +
            `(decode ${(p.winDecode / p.winN).toFixed(2)} + draw ${(p.winDraw / p.winN).toFixed(2)}) ` +
            `max=${p.winMax.toFixed(1)}ms blit-rate=${rate}/s ` +
            `overall avg=${((p.decodeSum + p.drawSum) / p.n).toFixed(2)}ms max=${p.max.toFixed(1)}ms`
          );
          p.winN = 0; p.winDecode = 0; p.winDraw = 0; p.winMax = 0; p.winStart = tEnd;
        }
      }
      // --- Diagnostic dump (--dump-sdb) ---
      // Records every blit's parameters and decodes the FULL source DIB once
      // per unique (bitsWA, imgW, imgH, biBitCount) tuple so we can inspect
      // sprite-sheet layout vs. the sub-rects pinball asks for.
      if (ctx.dumpSdb) {
        const callIdx = ctx.dumpSdb.log.length;
        const palIdx = (colorUse === 1) ? (dv.getUint32(0x6020, true) & 3) : -1;
        const key = `${bitsWA.toString(16)}_${imgW}x${imgH}_bpp${biBitCount}` +
                    (palIdx >= 0 ? `_pal${palIdx}` : '');
        // Read caller return address — top of stack at the time of the host
        // call (handle_StretchDIBits hasn't yet popped its 56-byte arg frame).
        let retAddr = 0;
        try {
          if (ctx.exports) {
            const e = ctx.exports;
            const esp = e.get_esp();
            const imageBase = e.get_image_base();
            retAddr = dv.getUint32(esp - imageBase + 0x12000, true);
          }
        } catch (_) {}
        ctx.dumpSdb.log.push(
          `#${callIdx} key=${key} ret=0x${retAddr.toString(16)} biH=${biHeight} (${topDown?'top-down':'bot-up'}) ` +
          `src=(${xSrc},${ySrc} ${wSrc}x${hSrc}) dst=(${xDst},${yDst} ${wDst}x${hDst}) ` +
          `rop=0x${(rop>>>0).toString(16)} colorUse=${colorUse} bits=0x${bitsWA.toString(16)} hdc=0x${hdc.toString(16)}`
        );
        // Snapshot the source DIB at multiple points so we can see if pinball
        // is mutating the back-buffer between blits. Tag each snapshot with the
        // call index it was captured at.
        const snapPoints = [0, 1, 5, 6, 100, 1000, 5000];
        const snapKey = snapPoints.includes(callIdx) ? `${key}_at${callIdx}` : null;
        // Save the SUB-RECT pixels for the first 30 sub-rect blits — shows what
        // pinball is reading at each blit, regardless of what surrounds it.
        if (callIdx < 30 && (wSrc !== imgW || hSrc !== imgH)) {
          const subKey = `subrect_${String(callIdx).padStart(3,'0')}_src${xSrc}x${ySrc}_${sw}x${sh}_dst${xDst}x${yDst}`;
          if (!ctx.dumpSdb.images.has(subKey)) {
            ctx.dumpSdb.images.set(subKey, { w: sw, h: sh, pixels: pixels.slice() });
          }
        }
        const decodeKey = snapKey || (ctx.dumpSdb.images.has(key) ? null : key);
        if (decodeKey && !ctx.dumpSdb.images.has(decodeKey)) {
          // Decode the entire source bitmap once
          const fullPx = new Uint8Array(imgW * imgH * 4);
          for (let row = 0; row < imgH; row++) {
            const rIdx = topDown ? row : (imgH - 1 - row);
            const rowOff = bitsWA + rIdx * rowBytes;
            for (let x = 0; x < imgW; x++) {
              const di = (row * imgW + x) * 4;
              let r = 0, g = 0, b = 0;
              if (biBitCount === 1) {
                const bit = (mem[rowOff + (x >> 3)] >> (7 - (x & 7))) & 1;
                // Same black-palette-entry-treated-as-missing bug as above.
                const pc1 = palette[bit];
                const c = pc1 !== undefined ? pc1 : (bit ? 0xFFFFFF : 0);
                r = (c >> 16) & 0xFF; g = (c >> 8) & 0xFF; b = c & 0xFF;
              } else if (biBitCount === 4) {
                const nib = (x & 1) ? (mem[rowOff + (x >> 1)] & 0xF) : ((mem[rowOff + (x >> 1)] >> 4) & 0xF);
                const c = palette[nib] || 0;
                r = (c >> 16) & 0xFF; g = (c >> 8) & 0xFF; b = c & 0xFF;
              } else if (biBitCount === 8) {
                const c = palette[mem[rowOff + x]] || 0;
                r = (c >> 16) & 0xFF; g = (c >> 8) & 0xFF; b = c & 0xFF;
              } else if (biBitCount === 24) {
                const si = rowOff + x * 3;
                b = mem[si]; g = mem[si + 1]; r = mem[si + 2];
              } else if (biBitCount === 32) {
                const si = rowOff + x * 4;
                b = mem[si]; g = mem[si + 1]; r = mem[si + 2];
              }
              fullPx[di] = r; fullPx[di + 1] = g; fullPx[di + 2] = b; fullPx[di + 3] = 255;
            }
          }
          ctx.dumpSdb.images.set(decodeKey, { w: imgW, h: imgH, pixels: fullPx });
        }
      }
      return Math.abs(hDst);
    },
    gdi_frame_rect: (hdc, left, top, right, bottom, hbrush, hwnd) => {
      const t = _getDrawTarget(hdc, hwnd);
      if (!t) return 1;
      const c = t.ctx;
      // Resolve brush color
      let color = '#000000';
      const brObj = _gdiObjects[hbrush];
      if (brObj && brObj.color !== undefined) {
        const cr = brObj.color & 0xFF, cg = (brObj.color >> 8) & 0xFF, cb = (brObj.color >> 16) & 0xFF;
        color = `rgb(${cr},${cg},${cb})`;
      }
      const ox = t.ox, oy = t.oy;
      c.fillStyle = color;
      // Draw 1px frame
      c.fillRect(ox + left, oy + top, right - left, 1);           // top
      c.fillRect(ox + left, oy + bottom - 1, right - left, 1);    // bottom
      c.fillRect(ox + left, oy + top, 1, bottom - top);           // left
      c.fillRect(ox + right - 1, oy + top, 1, bottom - top);     // right
      return 1;
    },

    // --- Font support ---
    create_font: (height, weight, italic, facePtr) => {
      const face = facePtr ? readStr(facePtr, 64) : '';
      // Store LOGFONT lfHeight as-is; CSS px is realized per-DC in _resolveFont
      // (MM_TWIPS 400 → ~27px, MM_TEXT 13 → 13px).
      const lfHeight = height | 0;
      const provisionalPx = Math.abs(lfHeight) || 16;
      const css = _buildCssFont(provisionalPx > 96 ? Math.round(provisionalPx * 96 / 1440) : provisionalPx, weight, italic, face);
      return _gdiAlloc({ type: 'font', height: lfHeight, weight, italic, face, css, _cssPx: 0 });
    },
    measure_text: (hdc, textPtr, nCount) => {
      const mem = new Uint8Array(ctx.getMemory());
      let text = '';
      for (let i = 0; i < nCount && mem[textPtr + i]; i++) text += String.fromCharCode(mem[textPtr + i]);
      const font = _resolveFont(hdc);
      let px;
      if (ctx.renderer) {
        const c = ctx.renderer.ctx;
        c.font = font;
        px = Math.round(c.measureText(text).width);
      } else {
        // Node/headless: approximate
        const sz = parseInt(font.match(/(\d+)px/)?.[1]) || 13;
        px = text.length * Math.round(sz * 0.6);
      }
      return _pxWidthToLogical(hdc, px);
    },
    get_text_metrics: (hdc) => {
      // Returns packed: (height | (aveCharWidth << 16)) in LOGICAL units.
      const dc = _getDcState(hdc);
      const fontObj = dc.selectedFont ? _gdiObjects[dc.selectedFont] : null;
      const css = _resolveFont(hdc);
      let height;
      const lfH = fontObj ? Math.abs(fontObj.height | 0) : 0;
      if (fontObj && ((dc.mapMode | 0) > 1 || lfH > 96)) {
        // Balloon fonts: return twip lfHeight so CFontInfo::m_lineHeight matches
        // panel geometry (BORDERFUDGE=400, unit sizes in twips).
        height = lfH || 13;
      } else {
        height = parseInt(css.match(/(\d+)px/)?.[1]) || 13;
      }
      let aveWPx = Math.round((parseInt(css.match(/(\d+)px/)?.[1]) || 13) * 0.6);
      if (ctx.renderer) {
        const c = ctx.renderer.ctx;
        c.font = css;
        aveWPx = Math.round(c.measureText('x').width);
      }
      const aveW = _pxWidthToLogical(hdc, aveWPx);
      return (height & 0xFFFF) | ((aveW & 0xFFFF) << 16);
    },

    // --- Math (FPU transcendentals) ---
    math_sin: Math.sin,
    math_cos: Math.cos,
    math_tan: Math.tan,
    math_atan2: Math.atan2,
    math_log2: Math.log2,
    math_pow2: (x) => 2 ** x,

    // --- Thread/event stubs (overridden by ThreadManager when active) ---
    create_thread: (startAddr, param, stackSize) => 0,
    exit_thread: (exitCode) => {},
    get_exit_code_thread: (handle) => 0x103, // STILL_ACTIVE
    create_event: (manualReset, initialState) => 0,
    set_event: (handle) => 1,
    reset_event: (handle) => 1,
    wait_single: (handle, timeout) => 0, // WAIT_OBJECT_0 — immediate success
    create_semaphore: (initialCount, maxCount) => 0,
    release_semaphore: (handle, releaseCount, lpPrevCountWA) => 1,
  };

  // --- Tracing wrapper ---
  // Wraps host functions to log calls when a trace category is enabled.
  // Categories: 'gdi' (CreateBitmap, BitBlt, SelectObject, etc.)
  const trace = ctx.trace || new Set();

  if (trace.has('wave') || trace.has('audio-stats')) {
    const hex = v => '0x' + (v >>> 0).toString(16);
    const traceWave = trace.has('wave');
    const stride = ctx.audioStatsStride || 50;
    // Share stats across threads: T4 is where waveOutWrite actually fires for Winamp.
    // Without this, the main-thread stats stay at 0 and the final summary lies.
    const stats = ctx._waveStats = ctx._waveStats || { open: 0, write: 0, writeBytes: 0, close: 0, lastFmt: null, lastWriteAt: 0 };
    const waveWrap = (name, fn, fmt) => {
      if (!host[name]) return;
      const orig = host[name];
      host[name] = (...args) => {
        const r = orig(...args);
        // fmt also accumulates stats — must run unconditionally,
        // not just when traceWave is on.
        const line = fmt(args, r);
        if (traceWave) console.log(`[wave] ${line}`);
        return r;
      };
    };
    waveWrap('wave_out_open', host.wave_out_open,
      ([rate, ch, bits, cb], r) => {
        stats.open++;
        stats.lastFmt = { rate, ch, bits };
        return `open(${rate}Hz ${ch}ch ${bits}bit cb=${hex(cb)}) → voice#${r}`;
      });
    waveWrap('wave_out_write', host.wave_out_write,
      ([h, p, len], r) => {
        stats.write++;
        stats.writeBytes += len;
        stats.lastWriteAt = Date.now();
        if (trace.has('audio-stats') && stats.write % stride === 0) {
          const f = stats.lastFmt;
          const secs = f ? (stats.writeBytes / (f.rate * f.ch * (f.bits / 8))).toFixed(2) : '?';
          const fmtStr = f ? `${f.rate}Hz s${f.bits}x${f.ch}` : '?';
          console.log(`[audio] ${stats.write} buffers, ${stats.writeBytes} B, ~${secs}s @ ${fmtStr}`);
        }
        return `write #${stats.write} h=${hex(h)} buf=${hex(p)} ${len} B`;
      });
    waveWrap('wave_out_close', host.wave_out_close,
      ([h], r) => { stats.close++; return `close(h=${hex(h)})`; });
    waveWrap('wave_out_get_pos', host.wave_out_get_pos,
      ([h], r) => `getPos(h=${hex(h)}) → ${r}`);
    waveWrap('wave_out_set_volume', host.wave_out_set_volume,
      ([h, v], r) => `setVolume(h=${hex(h)} v=${hex(v)})`);
    ctx._finalizeWaveTrace = () => {
      if (trace.has('wave')) {
        console.log(`[wave] totals: open=${stats.open} write=${stats.write} (${stats.writeBytes} B) close=${stats.close}`);
      }
      if (trace.has('audio-stats')) {
        const idle = stats.lastWriteAt ? ((Date.now() - stats.lastWriteAt) / 1000).toFixed(1) : '?';
        console.log(`[audio] final: ${stats.write} buffers / ${stats.writeBytes} B; idle since last write: ${idle}s`);
      }
    };
  }

  if (trace.has('gdi')) {
    const hex = v => '0x' + (v >>> 0).toString(16);
    const ropNames = {
      0x00CC0020: 'SRCCOPY', 0x00330008: 'NOTSRCCOPY', 0x008800C6: 'SRCAND',
      0x00EE0086: 'SRCPAINT', 0x00660046: 'SRCINVERT',
      0x00000042: 'BLACKNESS', 0x00FF0062: 'WHITENESS',
      0x00F00021: 'PATCOPY', 0x00550009: 'DSTINVERT',
    };
    const wrap = (name, fn, fmt) => {
      host[name] = (...args) => {
        const r = fn(...args);
        console.log(`[gdi] ${_formatHostTrace(name, args, r) || fmt(args, r)}`);
        return r;
      };
    };
    wrap('gdi_create_bitmap', host.gdi_create_bitmap,
      ([w,h,bpp,p], r) => `CreateBitmap(${w}x${h} ${bpp}bpp bits=${hex(p)}) → ${hex(r)}`);
    wrap('gdi_create_dib_bitmap', host.gdi_create_dib_bitmap,
      ([bmi,bits,init], r) => { const o=_gdiObjects[r]; return `CreateDIBitmap(bmi=${hex(bmi)} bits=${hex(bits)} init=${init}) → ${hex(r)} ${o?o.w+'x'+o.h+' mono='+!!o.mono:'?'}`; });
    wrap('gdi_create_dib_section', host.gdi_create_dib_section,
      ([w,h,bpp,lp,bmi], r) => `CreateDIBSection(${w}x${h} ${bpp}bpp bits=${hex(lp)} bmi=${hex(bmi)}) → ${hex(r)}`);
    wrap('gdi_create_compat_dc', host.gdi_create_compat_dc,
      ([ref], r) => `CreateCompatibleDC(${hex(ref)}) → ${hex(r)}`);
    wrap('gdi_create_compat_bitmap', host.gdi_create_compat_bitmap,
      ([dc,w,h], r) => `CreateCompatibleBitmap(${hex(dc)} ${w}x${h}) → ${hex(r)}`);
    wrap('gdi_select_object', host.gdi_select_object,
      ([dc,obj], r) => `SelectObject(${hex(dc)}, ${hex(obj)}) → ${hex(r)}`);
    wrap('gdi_get_current_object', host.gdi_get_current_object,
      ([dc,t], r) => `GetCurrentObject(${hex(dc)}, type=${t}) → ${hex(r)}`);
    wrap('gdi_bitblt', host.gdi_bitblt,
      ([ddc,dx,dy,w,h,sdc,sx,sy,rop], r) =>
        `BitBlt(dst=${hex(ddc)}(${dx},${dy}) ${w}x${h} ← src=${hex(sdc)}(${sx},${sy}) ${ropNames[rop]||hex(rop)}) → ${r}`);
    if (host.gdi_patblt) wrap('gdi_patblt', host.gdi_patblt,
      ([dc,x,y,w,h,rop], r) => `PatBlt(${hex(dc)} (${x},${y}) ${w}x${h} ${ropNames[rop]||hex(rop)}) → ${r}`);
    wrap('gdi_stretch_blt', host.gdi_stretch_blt,
      ([ddc,dx,dy,dw,dh,sdc,sx,sy,sw,sh,rop], r) =>
        `StretchBlt(dst=${hex(ddc)}(${dx},${dy}) ${dw}x${dh} ← src=${hex(sdc)}(${sx},${sy}) ${sw}x${sh} ${ropNames[rop]||hex(rop)}) → ${r}`);
    wrap('gdi_fill_rect', host.gdi_fill_rect,
      ([dc,l,t,r2,b,br], r) => `FillRect(${hex(dc)} (${l},${t})-(${r2},${b}) brush=${hex(br)}) → ${r}`);
    if (host.gdi_draw_edge) wrap('gdi_draw_edge', host.gdi_draw_edge,
      ([dc,l,t,r2,b,e,f], r) => `DrawEdge(${hex(dc)} (${l},${t})-(${r2},${b}) edge=${hex(e)} flags=${hex(f)}) → ${r}`);
    if (host.gdi_rectangle) wrap('gdi_rectangle', host.gdi_rectangle,
      ([dc,l,t,r2,b], r) => `Rectangle(${hex(dc)} (${l},${t})-(${r2},${b})) → ${r}`);
    if (host.gdi_ellipse) wrap('gdi_ellipse', host.gdi_ellipse,
      ([dc,l,t,r2,b], r) => `Ellipse(${hex(dc)} (${l},${t})-(${r2},${b})) → ${r}`);
    if (host.gdi_polygon) wrap('gdi_polygon', host.gdi_polygon,
      ([dc,pts,n], r) => `Polygon(${hex(dc)} pts=${hex(pts)} n=${n}) → ${r}`);
    if (host.gdi_move_to) wrap('gdi_move_to', host.gdi_move_to,
      ([dc,x,y], r) => `MoveTo(${hex(dc)} ${x},${y}) → ${r}`);
    if (host.gdi_line_to) wrap('gdi_line_to', host.gdi_line_to,
      ([dc,x,y], r) => `LineTo(${hex(dc)} ${x},${y}) → ${r}`);
    if (host.gdi_arc) wrap('gdi_arc', host.gdi_arc,
      ([dc,l,t,r2,b], r) => `Arc(${hex(dc)} (${l},${t})-(${r2},${b})) → ${r}`);
    if (host.gdi_poly_bezier_to) wrap('gdi_poly_bezier_to', host.gdi_poly_bezier_to,
      ([dc,pts,n], r) => `PolyBezierTo(${hex(dc)} pts=${hex(pts)} n=${n}) → ${r}`);
    if (host.gdi_poly_bezier) wrap('gdi_poly_bezier', host.gdi_poly_bezier,
      ([dc,pts,n], r) => `PolyBezier(${hex(dc)} pts=${hex(pts)} n=${n}) → ${r}`);
    if (host.gdi_polyline_to) wrap('gdi_polyline_to', host.gdi_polyline_to,
      ([dc,pts,n], r) => `PolylineTo(${hex(dc)} pts=${hex(pts)} n=${n}) → ${r}`);
    if (host.gdi_set_pixel) wrap('gdi_set_pixel', host.gdi_set_pixel,
      ([dc,x,y,c], r) => `SetPixel(${hex(dc)} ${x},${y} color=${hex(c)}) → ${hex(r)}`);
    if (host.gdi_set_text_color) wrap('gdi_set_text_color', host.gdi_set_text_color,
      ([dc,c], r) => `SetTextColor(${hex(dc)} ${hex(c)}) → ${hex(r)}`);
    if (host.gdi_set_bk_color) wrap('gdi_set_bk_color', host.gdi_set_bk_color,
      ([dc,c], r) => `SetBkColor(${hex(dc)} ${hex(c)}) → ${hex(r)}`);
    if (host.gdi_set_bk_mode) wrap('gdi_set_bk_mode', host.gdi_set_bk_mode,
      ([dc,m], r) => `SetBkMode(${hex(dc)} ${m}) → ${r}`);
	    if (host.gdi_draw_text) wrap('gdi_draw_text', host.gdi_draw_text,
	      ([dc,tp,n,rc,fmt,w], r) => {
	        let s = '';
	        try { const len = n === -1 ? 16 : Math.min(n, 32); const mem = new Uint8Array(ctx.getMemory(), tp, len); s = new TextDecoder(w ? 'utf-16le' : 'ascii').decode(mem).replace(/\0.*/,''); } catch (_) {}
	        let rr = '?';
	        try {
	          const dv = new DataView(ctx.getMemory());
	          rr = `${dv.getInt32(rc, true)},${dv.getInt32(rc + 4, true)},${dv.getInt32(rc + 8, true)},${dv.getInt32(rc + 12, true)}`;
	        } catch (_) {}
	        return `DrawText(${hex(dc)} "${s}" rect=${hex(rc)} [${rr}] fmt=${hex(fmt)}) → ${r}`;
	      });
    if (host.gdi_text_out) wrap('gdi_text_out', host.gdi_text_out,
      ([dc,x,y,tp,n,w], r) => {
        let s = '';
        try { const bytes = w ? Math.min(n, 32) * 2 : Math.min(n, 32); const mem = new Uint8Array(ctx.getMemory(), tp, bytes); s = new TextDecoder(w ? 'utf-16le' : 'ascii').decode(mem).replace(/\0.*/,''); } catch (_) {}
        return `TextOut(${hex(dc)} ${x},${y} "${s}" n=${n}${w?'W':''}) → ${r}`;
      });
    wrap('gdi_delete_object', host.gdi_delete_object,
      ([h], r) => `DeleteObject(${hex(h)}) → ${r}`);
    wrap('gdi_delete_dc', host.gdi_delete_dc,
      ([h], r) => `DeleteDC(${hex(h)}) → ${r}`);
    wrap('gdi_get_clip_box', host.gdi_get_clip_box,
      ([dc], r) => `GetClipBox(${hex(dc)}) → ${r & 0xFFFF}×${r >>> 16}`);
    wrap('gdi_load_bitmap', host.gdi_load_bitmap,
      ([hInst, id], r) => `LoadBitmap(hInst=${hex(hInst)}, resId=${id}) → ${hex(r)}`);
    wrap('gdi_create_solid_brush', host.gdi_create_solid_brush,
      ([color], r) => `CreateSolidBrush(0x${(color>>>0).toString(16).padStart(6,'0')}) → ${hex(r)}`);
    if (host.gdi_get_object) {
      wrap('gdi_get_object', host.gdi_get_object,
        ([h,sz,buf], r) => `GetObject(${hex(h)}, ${sz}, ${hex(buf)}) → ${r}`);
    }
  }

  if (trace.has('dx')) {
    const hex = v => '0x' + (v >>> 0).toString(16);
    const surfCap = (flags) => {
      const parts = [];
      if (flags & 1) parts.push('PRI');
      if (flags & 2) parts.push('BACK');
      if (flags & 4) parts.push('OFFSCR');
      if (flags & 0x100) parts.push('CK');
      return parts.join('|') || '?';
    };
    // Sample the first non-zero byte in a DIB region (up to 'max' bytes).
    // Returns -1 if all-zero, else the offset. Used to tell "empty DIB" apart
    // from "drawn but wrong colors".
    const firstNonZero = (wa, max) => {
      if (!wa) return -2;
      try {
        const mem = new Uint8Array(ctx.getMemory(), wa, max);
        for (let i = 0; i < max; i++) if (mem[i]) return i;
      } catch (_) { return -3; }
      return -1;
    };
    const sampleDwords = (wa, n) => {
      if (!wa) return [];
      try {
        const dv = new DataView(ctx.getMemory(), wa, n * 4);
        const out = [];
        for (let i = 0; i < n; i++) out.push('0x' + dv.getUint32(i * 4, true).toString(16).padStart(8, '0'));
        return out;
      } catch (_) { return ['?']; }
    };
    host.dx_trace = (kind, slot, a, b, c) => {
      switch (kind) {
        case 1: // Lock
          console.log(`[dx] Lock    slot=${slot} caps=${surfCap(a)} dib=${hex(b)} firstNonZero=${firstNonZero(b, 65536)}`);
          break;
        case 2: { // Unlock
          const where = firstNonZero(b, 65536);
          console.log(`[dx] Unlock  slot=${slot} caps=${surfCap(a)} dib=${hex(b)} firstNonZero=${where}${where >= 0 ? ' first4=' + sampleDwords(b + where, 1).join(',') : ''}`);
          break;
        }
        case 3: { // Blt: slot=dst_slot, a=src_slot(-1=fill), b=dst_dib, c=flags
          const fill = (c & 0x400) ? ' COLORFILL' : '';
          const src = a === 0xFFFFFFFF ? 'null' : a;
          console.log(`[dx] Blt     dst=${slot} ← src=${src}${fill} dstDib=${hex(b)} flags=${hex(c)}`);
          break;
        }
        case 4: // SetEntries: slot=palette_slot, a=startIdx, b=count, c=pal_wa
          console.log(`[dx] SetPal  palSlot=${slot} start=${a} count=${b} palWA=${hex(c)} first4=${sampleDwords(c + a * 4, 4).join(' ')}`);
          break;
        case 5: { // dx_present: slot=surface, a=bpp, b=dib_wa, c=primary_pal_wa
          const where = firstNonZero(b, 65536);
          const palFirst = c ? sampleDwords(c, 4).join(' ') : '(none)';
          let nz = 0;
          try {
            const scan = new Uint8Array(ctx.getMemory(), b, 640 * 480 * (a >> 3 || 4));
            for (let i = 0; i < scan.length; i++) if (scan[i]) nz++;
          } catch (_) {}
          console.log(`[dx] Present slot=${slot} bpp=${a} dib=${hex(b)} firstNonZero=${where} nzBytes=${nz} pal=${hex(c)} first4=${palFirst}`);
          break;
        }
        case 6: // Flip: slot=front, a=back_slot, b=new_front_dib, c=old_front_dib
          console.log(`[dx] Flip    front=${slot} back=${a} newFrontDib=${hex(b)} oldFrontDib=${hex(c)}`);
          break;
        case 7: { // D3DIM Execute instruction: slot=opcode, a=bSize, b=wCount, c=off
          const opNames = {
            1: 'POINT', 2: 'LINE', 3: 'TRIANGLE', 4: 'MATRIXLOAD', 5: 'MATRIXMULT',
            6: 'STATETRANSFORM', 7: 'STATELIGHT', 8: 'STATERENDER', 9: 'PROCESSVERTICES',
            10: 'TEXTURELOAD', 11: 'EXIT', 12: 'BRANCHFORWARD', 13: 'SPAN',
            14: 'SETSTATUS',
          };
          console.log(`[dx] Exec    op=${slot}(${opNames[slot] || '?'}) size=${a} count=${b} off=${hex(c)}`);
          break;
        }
        case 8: { // Execute entry: slot=bufPtr(guest), a=instr_off, b=instr_len
          const e = ctx.exports;
          const imageBase = e ? e.get_image_base() : 0;
          let retAddr = 0;
          try {
            const esp = e.get_esp();
            const retWa = esp - imageBase + 0x12000;
            retAddr = new DataView(ctx.getMemory(), retWa, 4).getUint32(0, true);
          } catch (_) {}
          let caller2 = 0;
          try {
            const ebp = e.get_ebp();
            if (ebp) {
              const callerRetWa = ebp + 4 - imageBase + 0x12000;
              caller2 = new DataView(ctx.getMemory(), callerRetWa, 4).getUint32(0, true);
            }
          } catch (_) {}
          console.log(`[dx] ExecIn bufGuest=${hex(slot)} instrOff=${a} instrLen=${b} caller=${hex(retAddr)} caller2=${hex(caller2)}`);
          if (trace.has('dx-raw') && b > 0 && b < 65536) {
            try {
              const wa = slot - imageBase + 0x12000 + a;
              const bytes = new Uint8Array(ctx.getMemory(), wa, b);
              const opNames = {
                1: 'POINT', 2: 'LINE', 3: 'TRIANGLE', 4: 'MATRIXLOAD', 5: 'MATRIXMULT',
                6: 'STATETRANSFORM', 7: 'STATELIGHT', 8: 'STATERENDER', 9: 'PROCESSVERTICES',
                10: 'TEXTURELOAD', 11: 'EXIT', 12: 'BRANCHFORWARD', 13: 'SPAN', 14: 'SETSTATUS',
              };
              // Walk D3DINSTRUCTIONs: 4-byte header (op, bSize, wCount), then bSize*wCount payload
              let off = 0;
              while (off + 4 <= bytes.length) {
                const op = bytes[off], bSize = bytes[off + 1];
                const wCount = bytes[off + 2] | (bytes[off + 3] << 8);
                const payload = bSize * wCount;
                const head = `  @+${off.toString().padStart(4)} op=${op}(${opNames[op] || '?'}) bSize=${bSize} wCount=${wCount} payload=${payload}`;
                let hexRow = '';
                const payEnd = Math.min(off + 4 + payload, bytes.length, off + 4 + 64);
                for (let i = off + 4; i < payEnd; i++) hexRow += bytes[i].toString(16).padStart(2, '0') + ' ';
                console.log(`[dx-raw]${head}${payload ? ' | ' + hexRow.trim() : ''}${payload > 64 ? ' ...' : ''}`);
                if (op === 11 || bSize === 0) break;
                off += 4 + payload;
              }
            } catch (err) {
              console.log(`[dx-raw] error: ${err.message}`);
            }
          }
          break;
        }
        case 14: // BltFastPos: slot=dst, a=src, b=dwX, c=dwY
          console.log(`[dx] BFPos   dst=${slot} ← src=${a} at=${b},${c}`);
          break;
        case 13: // ColorFill: slot=dst, a=fillColor, b=dx, c=dy
          console.log(`[dx] CFill   dst=${slot} color=${hex(a)} at=${b},${c}`);
          break;
        case 12: { // BltRect: slot=dst, a=src, b=lpDestRectGuest, c=lpSrcRectGuest
          const e = ctx.exports;
          const imageBase = e ? e.get_image_base() : 0;
          const readRect = (g) => {
            if (!g) return 'NULL';
            try {
              const wa = g - imageBase + 0x12000;
              const dv = new DataView(ctx.getMemory(), wa, 16);
              return `${dv.getInt32(0, true)},${dv.getInt32(4, true)}-${dv.getInt32(8, true)},${dv.getInt32(12, true)}`;
            } catch (_) { return '?'; }
          };
          console.log(`[dx] BltRect dst=${slot} ← src=${a === 0xFFFFFFFF ? 'null' : a} dstR=${readRect(b)} srcR=${readRect(c)}`);
          break;
        }
        case 11: { // BltFast: slot=dst, a=src, b=src_ckey, c=trans
          console.log(`[dx] BltFast dst=${slot} ← src=${a} srcCkey=${hex(b)} trans=${hex(c)}`);
          break;
        }
        case 10: { // Device2 DrawPrimitive: slot=primType, a=vtxType, b=count, c=lpvVerts(guest)
          const e = ctx.exports;
          const imageBase = e ? e.get_image_base() : 0;
          let retAddr = 0;
          try {
            const esp = e.get_esp();
            const retWa = esp - imageBase + 0x12000;
            retAddr = new DataView(ctx.getMemory(), retWa, 4).getUint32(0, true);
          } catch (_) {}
          const vWa = c - imageBase + 0x12000;
          let vs = ` <read OOB vWa=${hex(vWa)} memSize=${ctx.getMemory().byteLength}>`;
          try {
            const n = Math.min(b, 4);
            const dv = new DataView(ctx.getMemory(), vWa, n * 32);
            const out = [];
            for (let i = 0; i < n; i++) {
              const o = i * 32;
              const fx = dv.getFloat32(o, true).toFixed(2);
              const fy = dv.getFloat32(o + 4, true).toFixed(2);
              const fz = dv.getFloat32(o + 8, true).toFixed(2);
              const rhw = dv.getFloat32(o + 12, true).toFixed(2);
              const col = hex(dv.getUint32(o + 16, true));
              out.push(`v${i}(${fx},${fy},${fz},rhw=${rhw}) col=${col}`);
            }
            vs = '\n    ' + out.join('\n    ');
          } catch (e) { vs = ` <err: ${e.message}>`; }
          console.log(`[dx] DP2     primType=${slot} vtxType=${a} count=${b} lpv=${hex(c)} caller=${hex(retAddr)}${vs}`);
          break;
        }
        default:
          console.log(`[dx] kind=${kind} slot=${slot} a=${hex(a)} b=${hex(b)} c=${hex(c)}`);
      }
    };
  }

  // Merge storage imports (registry + INI files backed by localStorage)
  const _createStorageImports = (typeof StorageImports !== 'undefined' && StorageImports.createStorageImports)
    || (typeof require !== 'undefined' && (() => { try { return require('./storage').createStorageImports; } catch (_) { return null; } })());
  if (_createStorageImports) {
    const storageHost = _createStorageImports(ctx);
    Object.assign(host, storageHost);
  }

  // Merge filesystem imports (virtual FS backed by in-memory Map)
  const _createFsImports = (typeof FilesystemImports !== 'undefined' && FilesystemImports.createFilesystemImports)
    || (typeof require !== 'undefined' && (() => { try { return require('./filesystem').createFilesystemImports; } catch (_) { return null; } })());
  if (_createFsImports) {
    const fsHost = _createFsImports(ctx);
    Object.assign(host, fsHost);
  }

  // --- Generic host-function tracer ---
  // Enable with --trace-host=name1,name2 (CLI) or ctx.traceHost = Set of names.
  // Wraps any host import by name and logs args/return without a bespoke
  // formatter. Useful for one-off investigations so we stop editing source
  // to add console.log. Numbers render hex when >= 0x100.
  // Runs AFTER storage/fs/other merges so wrappable names include fs_* etc.
  if (ctx.traceHost && ctx.traceHost.size > 0) {
    const fmt = v => (typeof v === 'number')
      ? (Math.abs(v) >= 0x100 ? '0x' + (v >>> 0).toString(16) : String(v))
      : String(v);
    for (const name of ctx.traceHost) {
      if (typeof host[name] !== 'function') {
        console.warn(`[trace-host] no such host import: ${name}`);
        continue;
      }
      const orig = host[name];
      host[name] = (...args) => {
        const r = orig(...args);
        console.log(`[host] ${_formatHostTrace(name, args, r) || `${name}(${args.map(fmt).join(', ')}) => ${fmt(r)}`}`);
        return r;
      };
    }
  }

  // Z-order clipping no longer needed — each window draws to its own offscreen canvas.
  // The compositor in repaint() handles overlap by blitting back-to-front.

  // DLL file check for dynamic LoadLibraryA — check VFS for DLL files
  host.has_dll_file = (nameWA) => {
    const name = readStr(nameWA);
    const fileName = name.split('\\').pop().toLowerCase();
    if (ctx.vfs) {
      const tryPaths = [name.toLowerCase(), 'c:\\' + fileName, 'c:\\plugins\\' + fileName];
      for (const p of tryPaths) {
        if (ctx.vfs.files.has(p)) return 1;
      }
    }
    return 0;
  };

  // Comic Chat: after CreateRetainedPanel's CreateDIBSection, log API names
  // (via host.log from the IAT dispatcher) so a wedged OnDraw pins the call.
  {
    let _postDibLeft = 0;
    const _logOrig = host.log;
    host.log = function (ptr, len) {
      if (globalThis._ccDibDoneAt && _postDibLeft < 60) {
        try {
          const name = readStr(ptr, len || 64);
          if (name && name.length > 1) {
            console.log('[wine-post-dib-api]', _postDibLeft, name);
            _postDibLeft++;
          }
        } catch { /* */ }
      }
      return _logOrig && _logOrig.apply(this, arguments);
    };
    const _dibOrig = host.gdi_create_dib_section;
    if (typeof _dibOrig === 'function') {
      host.gdi_create_dib_section = function (...args) {
        const r = _dibOrig.apply(this, args);
        globalThis._ccDibDoneAt = Date.now();
        _postDibLeft = 0;
        console.log('[wine-post-dib] armed');
        return r;
      };
    }
  }

  return { host, readStr, gdi: { _gdiObjects, _dcState, _gdiAlloc, _getDC, _getClientOrigin, handleBox: _handleBox, _dcTable, dcHandleBox: _dcHandleBox, presentBestDxOffscreen: _presentBestDxOffscreen } };
}

if (typeof module !== 'undefined') module.exports = { createHostImports };
