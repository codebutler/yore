// lib/remote-core.ts
var FRAME_CALL = 15;
var FRAME_EVENT = 16;
var FRAME_SURFACE = 17;
var SURFACE_LEN = 65;
var FRAME_CONN_OPEN = 3;
var FRAME_CONN_CLOSE = 4;
var FRAME_HANDLE_OPEN = 8;
var FRAME_HANDLE_CLOSE = 9;
var FRAME_ACK = 11;
var FRAME_FEATURE = 12;
var SURFACE_DESTROYED = 4294967295;
var MAX_MIME = 256;
var MAX_MIMES = 32;
var MAX_SELECTION = 64 << 20;
var CALLS = {
  wland_init: [1, "iiu"],
  wland_set_gpu_source: [2, "u"],
  wland_set_dpr: [3, "ii"],
  wland_desktop_size: [4, "ii"],
  wland_set_suspended: [5, "u"],
  wland_pointer_enter: [6, "uuii"],
  wland_pointer_leave: [7, "u"],
  wland_pointer_motion: [8, "uuiiiiiid"],
  wland_pointer_lock_granted: [9, "uu"],
  wland_pointer_lock_lost: [10, "u"],
  wland_pointer_button: [11, "uuuu"],
  wland_pointer_axis: [12, "uuuii"],
  wland_keyboard_enter: [13, "uu"],
  wland_keyboard_leave: [14, "u"],
  wland_key: [15, "uuuu"],
  wland_keyboard_locks: [16, "u"],
  wland_set_maximized: [19, "uuuu"],
  wland_set_fullscreen: [20, "uuuu"],
  wland_set_minimized: [21, "uuu"],
  wland_popup_dismiss: [22, "uu"],
  wland_request_resize: [23, "uuiiu"],
  wland_drag_motion: [24, "uuuii"],
  wland_drag_drop: [25, "u"],
  wland_drag_cancel: [26, ""],
  wland_close: [29, "uu"],
  wland_set_bounds: [30, "iiii"],
  wland_set_visible: [31, "uuu"],
  wland_set_tiled: [32, "uuuiiu"],
  wland_set_window_position: [33, "uuii"],
  wland_touch_down: [34, "uuuiii"],
  wland_touch_motion: [35, "uuiii"],
  wland_touch_up: [36, "uui"],
  wland_touch_frame: [37, "u"],
  wland_touch_cancel: [38, "u"]
};
var OP_PREEDIT = 17;
var OP_COMMIT_STRING = 18;
var OP_SET_SELECTION = 27;
var OP_READ_SELECTION = 28;
var OP_DRAG_BEGIN = 39;
var OP_DRAG_DATA = 40;
function encodeCall(op, kinds, args, type = FRAME_CALL) {
  let len = 0;
  for (let i = 0;i < kinds.length; i++) {
    const k = kinds[i];
    len += k === "d" ? 8 : k === "b" ? 4 + args[i].length : 4;
  }
  const out = new Uint8Array(7 + len);
  const dv = new DataView(out.buffer);
  out[0] = type;
  dv.setUint16(1, op, true);
  dv.setUint32(3, len, true);
  let at = 7;
  for (let i = 0;i < kinds.length; i++) {
    const k = kinds[i], v = args[i];
    if (k === "b") {
      const b = v;
      dv.setUint32(at, b.length, true);
      out.set(b, at + 4);
      at += 4 + b.length;
    } else if (k === "d") {
      dv.setFloat64(at, Number(v), true);
      at += 8;
    } else {
      if (k === "u")
        dv.setUint32(at, Number(v) >>> 0, true);
      else
        dv.setInt32(at, Number(v) | 0, true);
      at += 4;
    }
  }
  return out;
}

class Args {
  dv;
  bytes;
  at;
  end;
  constructor(bytes, start, end) {
    this.bytes = bytes;
    this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.at = start;
    this.end = end;
  }
  need(n) {
    if (this.at + n > this.end)
      throw new RangeError("short");
    const at = this.at;
    this.at += n;
    return at;
  }
  u32() {
    return this.dv.getUint32(this.need(4), true);
  }
  i32() {
    return this.dv.getInt32(this.need(4), true);
  }
  data() {
    const n = this.u32();
    const at = this.need(n);
    return this.bytes.subarray(at, at + n);
  }
}
function createRemoteCore(options) {
  const { real, env, send, frameLen, log } = options;
  const surfaces = new Map;
  let positionsDirty = false;
  let locks = options.locks & 3;
  let selection = { conn: 0, mimes: [] };
  const dec = new TextDecoder;
  const enc = new TextEncoder;
  const fixedAlloc = real.wland_alloc(32);
  const placeAt = fixedAlloc + 3 & ~3, geometryAt = placeAt + 12;
  if (!fixedAlloc)
    log("remote core: wland_alloc failed");
  const mem = (ptr, len) => new Uint8Array(real.memory.buffer, ptr, len);
  const call = (op, kinds, ...args) => {
    send(encodeCall(op, kinds, args));
    return 0;
  };
  function inWasm(bytes, fn) {
    const size = bytes.length + 4;
    const p = real.wland_alloc(size);
    if (!p) {
      log("remote core: wland_alloc failed");
      return;
    }
    const at = p + 3 & ~3;
    mem(at, bytes.length).set(bytes);
    try {
      fn(at, bytes.length);
    } finally {
      real.wland_free(p, size);
    }
  }
  const record = (conn, surface) => surfaces.get(`${conn >>> 0}:${surface >>> 0}`);
  const getter = (field) => (conn, surface) => record(conn, surface)?.[field] ?? 0;
  function surfaceFrame(dv, off) {
    const f = (i) => dv.getInt32(off + 1 + i * 4, true);
    const u = (i) => dv.getUint32(off + 1 + i * 4, true);
    const key = `${u(0)}:${u(1)}`;
    const rec = {
      role: u(2),
      scale: f(3),
      viewW: f(4),
      viewH: f(5),
      state: u(6),
      root: u(7),
      parent: u(8),
      x: f(9),
      y: f(10),
      z: f(11),
      gx: f(12),
      gy: f(13),
      gw: f(14),
      gh: f(15)
    };
    const old = surfaces.get(key);
    if (old && (old.x !== rec.x || old.y !== rec.y || old.z !== rec.z))
      positionsDirty = true;
    surfaces.set(key, rec);
  }
  function dropConn(conn) {
    const prefix = `${conn}:`;
    for (const key of surfaces.keys())
      if (key.startsWith(prefix))
        surfaces.delete(key);
  }
  function event(op, a) {
    switch (op) {
      case 1:
        return inWasm(a.data(), (p, n) => env.js_log(p, n));
      case 2: {
        const conn = a.u32(), surface = a.u32();
        return inWasm(a.data(), (p, n) => env.js_set_title(conn, surface, p, n));
      }
      case 3: {
        const conn = a.u32(), surface = a.u32(), value = a.u32();
        env.js_surface_event(conn, surface, value);
        if (value === SURFACE_DESTROYED)
          surfaces.delete(`${conn}:${surface}`);
        return;
      }
      case 4: {
        const conn = a.u32(), surface = a.u32(), kind = a.u32(), value = a.u32();
        return env.js_interactive(conn, surface, kind, value);
      }
      case 5: {
        const conn = a.u32(), shape = a.u32();
        return env.js_cursor_shape(conn, shape);
      }
      case 6: {
        const conn = a.u32(), surface = a.u32(), hx = a.i32(), hy = a.i32();
        return env.js_cursor_surface(conn, surface, hx, hy);
      }
      case 7: {
        const conn = a.u32(), active = a.u32(), x = a.i32(), y = a.i32(), w = a.i32(), h = a.i32();
        return env.js_text_input(conn, active, x, y, w, h);
      }
      case 8: {
        const conn = a.u32(), surface = a.u32(), infinite = a.u32(), n = a.u32();
        if (n > (a.end - a.at) / 16)
          throw new RangeError("short");
        const at = a.need(n * 16);
        return inWasm(a.bytes.subarray(at, at + n * 16), (p) => env.js_input_region(conn, surface, infinite, p, n));
      }
      case 9: {
        const conn = a.u32(), surface = a.u32();
        return env.js_pointer_lock(conn, surface);
      }
      case 10: {
        const conn = a.u32(), mimes = a.data();
        const source = a.at < a.end ? a.u32() : 0;
        selection = { conn, mimes: mimes.length ? dec.decode(mimes).split("\x00") : [] };
        return inWasm(mimes, (p, n) => env.js_selection(conn, p, n, source));
      }
      case 11: {
        const id = a.u32(), status = a.u32();
        return inWasm(a.data(), (p, n) => env.js_selection_data(id, status, p, n));
      }
      case 12:
        locks = a.u32() & 3;
        return;
      case 13:
        return options.synced();
      case 14: {
        const conn = a.u32(), surface = a.u32();
        return inWasm(a.data(), (p, n) => env.js_set_app_id(conn, surface, p, n));
      }
      case 15: {
        const conn = a.u32(), surface = a.u32(), minW = a.i32(), minH = a.i32(), maxW = a.i32(), maxH = a.i32();
        return env.js_size_limits(conn, surface, minW, minH, maxW, maxH);
      }
      case 16: {
        const conn = a.u32(), surface = a.u32(), decorated = a.u32();
        return env.js_decoration(conn, surface, decorated);
      }
      case 17: {
        const conn = a.u32(), surface = a.u32(), serial = a.u32(), w = a.i32(), h = a.i32(), states = a.u32(), cause = a.u32();
        return env.js_configure(conn, surface, serial, w, h, states, cause);
      }
      case 18: {
        const conn = a.u32(), surface = a.u32(), serial = a.u32(), w = a.i32(), h = a.i32();
        return env.js_acked(conn, surface, serial, w, h);
      }
      case 19: {
        const conn = a.u32(), bound = a.u32();
        return env.js_touch_bound(conn, bound);
      }
      case 20:
        return env.js_drag_action(a.u32());
      default:
        return;
    }
  }
  function onFrame(ptr, len) {
    const bytes = mem(ptr, len).slice();
    const dv = new DataView(bytes.buffer);
    let off = 0;
    while (off < len) {
      const n = frameLen(dv, off, len);
      if (n <= 0 || off + n > len) {
        log(`session: bad frame at ${off} (${len}B run): rest dropped`);
        return 0;
      }
      const t = bytes[off];
      switch (t) {
        case FRAME_EVENT: {
          const op = dv.getUint16(off + 1, true);
          try {
            event(op, new Args(bytes, off + 7, off + n));
          } catch (e) {
            if (!(e instanceof RangeError))
              throw e;
            log(`session: EVENT ${op} with ${n - 7} bytes of arguments: too short, skipped`);
          }
          break;
        }
        case FRAME_SURFACE:
          surfaceFrame(dv, off);
          break;
        case FRAME_CONN_OPEN:
          break;
        case FRAME_CONN_CLOSE: {
          const conn = dv.getUint32(off + 1, true);
          dropConn(conn);
          env.js_conn_close(conn);
          break;
        }
        case FRAME_HANDLE_OPEN:
        case FRAME_HANDLE_CLOSE:
          real.wland_on_frame(ptr + off, n);
          break;
        case FRAME_FEATURE:
          break;
        default:
          log(`session: frame type 0x${t.toString(16)} on a session link: skipped`);
      }
      off += n;
    }
    return 0;
  }
  function wellFormed(b) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    let at = 0, blobs = 0, total = 0;
    const mimes = new Set;
    while (at < b.length) {
      if (b.length - at < 4)
        return false;
      const ml = dv.getUint32(at, true);
      if (ml === 0 || ml > MAX_MIME || b.length - at - 4 < ml + 4)
        return false;
      const mime = b.subarray(at + 4, at + 4 + ml);
      if (mime.includes(0))
        return false;
      at += 4 + ml;
      const dl = dv.getUint32(at, true);
      at += 4;
      if (dl === 4294967295) {
        if (!blobs)
          return false;
      } else {
        if (b.length - at < dl)
          return false;
        total += dl;
        if (total > MAX_SELECTION || blobs === MAX_MIMES)
          return false;
        blobs++;
        at += dl;
      }
      mimes.add(dec.decode(mime));
      if (mimes.size > MAX_MIMES)
        return false;
    }
    return true;
  }
  const core = {
    memory: real.memory,
    wland_version: () => real.wland_version(),
    wland_alloc: (len) => real.wland_alloc(len),
    wland_free: (ptr, len) => real.wland_free(ptr, len),
    wland_swizzle: (...a) => real.wland_swizzle(...a),
    wland_decode_buffer: (ptr, len) => real.wland_decode_buffer(ptr, len),
    wland_commit_notice: (ptr, len) => real.wland_commit_notice(ptr, len),
    wland_on_frame: onFrame,
    wland_tick: () => 0,
    wland_note_buffer_size: () => 0,
    wland_commit_ack: (conn, serial) => {
      const f = new Uint8Array(9);
      const dv = new DataView(f.buffer);
      f[0] = FRAME_ACK;
      dv.setUint32(1, conn >>> 0, true);
      dv.setUint32(5, serial >>> 0, true);
      send(f);
      return 0;
    },
    wland_keyboard_locks: (l) => {
      locks = l & 3;
      return call(16, "u", l);
    },
    wland_text_input_preedit: (conn, ptr, len, begin, end) => call(OP_PREEDIT, "ubii", conn, mem(ptr, len).slice(), begin, end),
    wland_text_input_commit_string: (conn, ptr, len) => call(OP_COMMIT_STRING, "ub", conn, mem(ptr, len).slice()),
    wland_set_selection: (ptr, len) => {
      const b = len ? mem(ptr, len).slice() : new Uint8Array(0);
      if (len && !wellFormed(b))
        return 0;
      call(OP_SET_SELECTION, "b", b);
      return 1;
    },
    wland_drag_begin: (ptr, len, actions) => {
      const mimes = mem(ptr, len).slice();
      const list = len ? dec.decode(mimes).split("\x00") : [];
      if (!list.length || new Set(list).size > MAX_MIMES || list.some((m) => !m || enc.encode(m).length > MAX_MIME))
        return 0;
      if (!(actions & 3))
        return 0;
      call(OP_DRAG_BEGIN, "bu", mimes, actions);
      return 1;
    },
    wland_drag_data: (ptr, len) => {
      const b = len ? mem(ptr, len).slice() : new Uint8Array(0);
      if (len && !wellFormed(b))
        return 0;
      call(OP_DRAG_DATA, "b", b);
      return 1;
    },
    wland_read_selection: (ptr, len, id, max) => {
      const mime = mem(ptr, len).slice();
      if (selection.conn === 0 || !selection.mimes.includes(dec.decode(mime)))
        return 0;
      call(OP_READ_SELECTION, "buu", mime, id, max);
      return 1;
    },
    wland_surface_role: getter("role"),
    wland_surface_scale: getter("scale"),
    wland_surface_view_w: getter("viewW"),
    wland_surface_view_h: getter("viewH"),
    wland_toplevel_state: getter("state"),
    wland_surface_root: getter("root"),
    wland_surface_parent: getter("parent"),
    wland_surface_z: getter("z"),
    wland_surface_abs_x: getter("x"),
    wland_surface_abs_y: getter("y"),
    wland_surface_place: (conn, surface) => {
      const r = record(conn, surface);
      new Int32Array(real.memory.buffer, placeAt, 3).set(r ? [r.x, r.y, r.z] : [0, 0, 0]);
      return placeAt;
    },
    wland_window_geometry: (conn, surface) => {
      const r = record(conn, surface);
      new Int32Array(real.memory.buffer, geometryAt, 4).set(r ? [r.gx, r.gy, r.gw, r.gh] : [0, 0, 0, 0]);
      return geometryAt;
    },
    wland_take_positions_dirty: () => {
      const d = positionsDirty;
      positionsDirty = false;
      return d ? 1 : 0;
    },
    wland_keyboard_locks_state: () => locks,
    wland_selection_bridged: () => 1,
    wland_external_buffers: () => 0
  };
  for (const [name, [op, kinds]] of Object.entries(CALLS)) {
    if (name === "wland_keyboard_locks")
      continue;
    core[name] = (...args) => call(op, kinds, ...args.slice(0, kinds.length));
  }
  const pointerIn = new Set;
  const { wland_pointer_enter: enter, wland_pointer_leave: leave } = core;
  core.wland_pointer_enter = (conn, ...rest) => {
    pointerIn.add(conn >>> 0);
    return enter(conn, ...rest);
  };
  core.wland_pointer_leave = (conn, ...rest) => {
    const r = leave(conn, ...rest);
    if (pointerIn.delete(conn >>> 0))
      env.js_cursor_shape(conn, 0);
    return r;
  };
  return core;
}

// lib/link-ws.ts
function createWsLink(url) {
  let ws;
  let closed = false;
  return {
    start({ onOpen, onMessage, onClose, onError }) {
      if (closed)
        return;
      ws = new WebSocket(url);
      ws.binaryType = "arraybuffer";
      ws.onopen = () => onOpen();
      ws.onerror = () => onError("connection error");
      ws.onclose = (ev) => onClose({ takenOver: ev.code === 4000 });
      ws.onmessage = (ev) => onMessage(ev.data);
    },
    send(bytes) {
      ws.send(bytes);
    },
    close() {
      closed = true;
      if (!ws)
        return;
      ws.onopen = ws.onmessage = ws.onerror = ws.onclose = null;
      ws.close();
    },
    get bufferedAmount() {
      return ws ? ws.bufferedAmount : 0;
    }
  };
}
// lib/link-stream.ts
var MAX_RECORD = 256 * 1024 * 1024;
var reason = (e) => e instanceof Error && e.message ? e.message : String(e);
var SILENT = { onOpen() {}, onMessage() {}, onClose() {}, onError() {} };
var closeStream = (st) => {
  try {
    if (st && st.close)
      st.close();
  } catch {}
};
var isIterable = (s) => !!s && typeof s[Symbol.asyncIterator] === "function";
function createStreamLink(source) {
  let cb = SILENT;
  let cur = null;
  let stopped = false;
  function finish(c, error) {
    if (c.closed)
      return;
    c.closed = true;
    if (cur === c)
      cur = null;
    if (error !== undefined)
      cb.onError(String(error));
    c.reader.cancel().catch(() => {});
    c.writer.abort().catch(() => {});
    closeStream(c.s);
    cb.onClose({ takenOver: false });
  }
  async function serve(st) {
    let c;
    try {
      c = { s: st, reader: st.readable.getReader(), writer: st.writable.getWriter(), closed: false, buffered: 0 };
    } catch (e) {
      cb.onError(reason(e));
      cb.onClose({ takenOver: false });
      return;
    }
    cur = c;
    cb.onOpen();
    const head = new Uint8Array(4);
    let headFill = 0;
    let rec = null, recFill = 0;
    function feed(chunk) {
      const n = chunk.length;
      let off = 0;
      while (off < n && !c.closed) {
        if (rec === null) {
          let len;
          if (headFill === 0 && n - off >= 4) {
            len = (chunk[off] | chunk[off + 1] << 8 | chunk[off + 2] << 16 | chunk[off + 3] << 24) >>> 0;
            off += 4;
          } else {
            const take = Math.min(4 - headFill, n - off);
            head.set(chunk.subarray(off, off + take), headFill);
            headFill += take;
            off += take;
            if (headFill < 4)
              break;
            headFill = 0;
            len = (head[0] | head[1] << 8 | head[2] << 16 | head[3] << 24) >>> 0;
          }
          if (len < 1 || len > MAX_RECORD)
            return finish(c, `stream link: bad record length ${len}`);
          if (n - off >= len) {
            const msg = new Uint8Array(chunk.subarray(off, off + len));
            off += len;
            cb.onMessage(msg.buffer);
            continue;
          }
          rec = new Uint8Array(len);
          recFill = 0;
        }
        const take = Math.min(rec.length - recFill, n - off);
        rec.set(chunk.subarray(off, off + take), recFill);
        recFill += take;
        off += take;
        if (recFill === rec.length) {
          const msg = rec;
          rec = null;
          cb.onMessage(msg.buffer);
        }
      }
    }
    try {
      for (;; ) {
        const { value, done } = await c.reader.read();
        if (c.closed)
          return;
        if (done)
          return finish(c);
        if (value && value.length)
          feed(value);
      }
    } catch (e) {
      finish(c, reason(e));
    }
  }
  return {
    start(callbacks) {
      if (stopped)
        return;
      cb = callbacks;
      const failed = (e) => {
        cb.onError(reason(e));
        cb.onClose({ takenOver: false });
      };
      if (isIterable(source)) {
        (async () => {
          for await (const st of source) {
            if (stopped) {
              closeStream(st);
              break;
            }
            await serve(st);
          }
        })().catch(failed);
      } else {
        Promise.resolve(source).then((st) => stopped ? closeStream(st) : serve(st), failed);
      }
    },
    close() {
      if (stopped)
        return;
      stopped = true;
      cb = SILENT;
      if (cur)
        finish(cur);
      if (isIterable(source) && typeof source.close === "function") {
        try {
          source.close();
        } catch {}
      }
    },
    send(bytes) {
      const c = cur;
      if (!c)
        return;
      const n = bytes.length;
      const rec = new Uint8Array(4 + n);
      new DataView(rec.buffer).setUint32(0, n, true);
      rec.set(bytes, 4);
      c.buffered += n;
      c.writer.write(rec).then(() => {
        c.buffered -= n;
      }, (e) => finish(c, reason(e)));
    },
    get bufferedAmount() {
      return cur ? cur.buffered : 0;
    }
  };
}

// lib/engine.ts
var ROLE_NONE = 0;
var ROLE_TOPLEVEL = 1;
var ROLE_SUBSURFACE = 2;
var ROLE_CURSOR = 3;
var ROLE_POPUP = 4;
var ROLE_DND_ICON = 5;
var EDGE_TOP = 1;
var EDGE_BOTTOM = 2;
var EDGE_LEFT = 4;
var EDGE_RIGHT = 8;
var DND_COPY = 1;
var DND_MOVE = 2;
var NO_SELECTION_BRIDGE = "relay does not support clipboard bridging (no FEATURE selection_cache: wlandr 0.1.0?)";
var TEXT_MIMES = ["text/plain;charset=utf-8", "UTF8_STRING", "text/plain", "TEXT", "STRING"];
async function readSelectionText(engine, options) {
  if (engine.selectionBridged() === false)
    throw new Error(NO_SELECTION_BRIDGE);
  const offered = engine.selection().mimes;
  const mime = TEXT_MIMES.find((m) => offered.includes(m));
  if (!mime)
    return null;
  const bytes = await engine.readSelection(mime, options);
  return bytes ? new TextDecoder().decode(bytes) : null;
}
function setSelectionText(engine, text) {
  if (!text)
    return engine.setSelection(null);
  const data = {};
  for (const m of TEXT_MIMES)
    data[m] = text;
  return engine.setSelection(data);
}
function inRegion(region, x, y) {
  if (!region)
    return true;
  for (let i = 0;i + 3 < region.length; i += 4) {
    if (x >= region[i] && y >= region[i + 1] && x < region[i] + region[i + 2] && y < region[i + 1] + region[i + 3])
      return true;
  }
  return false;
}
function stackOrder(nodes, root) {
  const by = new Map;
  for (const n of nodes)
    by.set(n.surface, n);
  const kids = new Map;
  for (const n of nodes) {
    if (n.surface === root)
      continue;
    const p = n.parent && n.parent !== n.surface && by.has(n.parent) ? n.parent : root;
    let list = kids.get(p);
    if (!list)
      kids.set(p, list = []);
    list.push(n);
  }
  const out = [];
  const seen = new Set;
  const below = (n) => n.role !== ROLE_POPUP && (n.z ?? 0) < 0;
  const order = (a, b) => {
    const pa = a.role === ROLE_POPUP ? 1 : 0, pb = b.role === ROLE_POPUP ? 1 : 0;
    return pa - pb || (pa ? 0 : (a.z ?? 0) - (b.z ?? 0)) || a.seq - b.seq;
  };
  const visit = (n) => {
    if (seen.has(n.surface))
      return;
    seen.add(n.surface);
    const list = (kids.get(n.surface) || []).slice().sort(order);
    for (const k of list)
      if (below(k))
        visit(k);
    out.push(n);
    for (const k of list)
      if (!below(k))
        visit(k);
  };
  const top = by.get(root);
  if (top)
    visit(top);
  else
    for (const k of (kids.get(root) || []).slice().sort(order))
      visit(k);
  for (const n of [...nodes].sort((a, b) => a.seq - b.seq))
    if (!seen.has(n.surface))
      visit(n);
  return out;
}
var CURSORS = [
  "",
  "default",
  "context-menu",
  "help",
  "pointer",
  "progress",
  "wait",
  "cell",
  "crosshair",
  "text",
  "vertical-text",
  "alias",
  "copy",
  "move",
  "no-drop",
  "not-allowed",
  "grab",
  "grabbing",
  "e-resize",
  "n-resize",
  "ne-resize",
  "nw-resize",
  "s-resize",
  "se-resize",
  "sw-resize",
  "w-resize",
  "ew-resize",
  "ns-resize",
  "nesw-resize",
  "nwse-resize",
  "col-resize",
  "row-resize",
  "all-scroll",
  "zoom-in",
  "zoom-out"
];
var SURFACE_DESTROYED2 = 4294967295;
var BACKPRESSURE_BYTES = 256 * 1024;
var FRAME_BUFFER = 2;
var FRAME_CONN_OPEN2 = 3;
var FRAME_CONN_CLOSE2 = 4;
var FRAME_BUFFER_LZ = 7;
var FRAME_HANDLE_OPEN2 = 8;
var FRAME_COMMIT = 10;
var FRAME_FEATURE2 = 12;
var FEATURE_SESSION = 4;
var BUFFER_HEADER = 21;
var NOTICE_WORDS = 14;
var EMPTY = new Uint8Array(0);
var WL_SHM_ARGB8888 = 0;
var fixed = (v) => Math.round(v * 256);
var thenable = (v) => v !== null && typeof v === "object" && typeof v.then === "function";
async function createEngine(options) {
  const { link, onEvent } = options;
  if (!link)
    throw new Error("createEngine: options.link is required");
  if (typeof onEvent !== "function")
    throw new Error("createEngine: options.onEvent is required");
  const buffers = options.buffers || null;
  const gpu = options.gpu || null;
  const gpuMask = (gpu && typeof gpu.resolve === "function" ? 1 : 0) | (gpu && typeof gpu.resolveExternal === "function" ? 2 : 0);
  let gpuWarned = false, extWarned = false;
  const stale = new Set;
  const placed = new Map;
  const wantRgba = !!options.rgba;
  const dec = new TextDecoder;
  const enc = new TextEncoder;
  const stats = { bytesIn: 0, bytesOut: 0, commits: 0, motions: 0, sentMotions: 0, backpressured: 0 };
  const output = { scale: 1, scale120: 120, width: 0, height: 0, suspended: false };
  const decorations = options.decorations === "server" ? 1 : 0;
  const bounds = [0, 0, 0, 0];
  let locks = -1;
  let live = false;
  let disposed = false;
  const conns = new Set;
  const touchConns = new Set;
  let selection = { conn: 0, mimes: [] };
  let ownSelection = null;
  let dragAct = 0;
  const selectionReads = new Map;
  let nextRead = 1;
  let bridge = null;
  let noBridgeLogged = false;
  let extBuffers = null;
  let ex;
  let real;
  let session = null;
  let linkSettled = false;
  let strayLogged = false;
  const queue = [];
  let depth = 0;
  let draining = false;
  const dispatch = (ev) => {
    try {
      onEvent(ev);
    } catch (e) {
      queueMicrotask(() => {
        throw e;
      });
    }
  };
  const emit = (ev) => {
    if (disposed)
      return;
    if (depth > 0 || draining)
      queue.push(ev);
    else
      dispatch(ev);
  };
  const log = (line) => emit({ type: "log", line });
  function drain() {
    if (draining)
      return;
    draining = true;
    for (let i = 0;i < queue.length; i++)
      dispatch(queue[i]);
    queue.length = 0;
    draining = false;
  }
  function run(fn, ...args) {
    depth++;
    try {
      fn(...args);
    } finally {
      depth--;
    }
    if (depth === 0) {
      drain();
      if (inbox.length)
        pump();
    }
  }
  const str = (ptr, len) => dec.decode(new Uint8Array(ex.memory.buffer, ptr, len));
  const handles = new Map;
  let gen = 0;
  let stall = false;
  const reading = new Set;
  function closeToken(token) {
    for (const rd of reading)
      if (rd.token === token) {
        rd.close = true;
        return;
      }
    try {
      buffers.close(token);
    } catch (e) {
      emit({ type: "error", detail: `buffer source close: ${e}` });
    }
  }
  function broken(h, handle, why) {
    h.ok = false;
    emit({ type: "error", detail: `buffer handle ${handle} (conn ${h.conn}): ${why}` });
  }
  function closeHandles(match) {
    for (const [id, h] of handles) {
      if (!match(h))
        continue;
      handles.delete(id);
      if (h.ok)
        closeToken(h.token);
    }
  }
  function handleOpen(conn, handle, kind, a, b, offset, size) {
    const old = handles.get(handle);
    if (old && old.ok)
      closeToken(old.token);
    const h = { conn, size, token: undefined, ok: false };
    handles.set(handle, h);
    if (kind !== 1 && kind !== 2)
      return broken(h, handle, `unusable (kind ${a}, or bad handle bytes)`);
    if (!buffers)
      return broken(h, handle, `kind ${kind === 1 ? "kwshm" : "procfd"} from the relay, but this engine has no buffer source`);
    const desc = kind === 1 ? { kind: "kwshm", id: a, size } : { kind: "procfd", pid: a, fd: b, offset, size };
    let r;
    try {
      r = buffers.open(desc, conn);
    } catch (e) {
      return broken(h, handle, `open failed: ${e}`);
    }
    if (!thenable(r)) {
      h.token = r;
      h.ok = true;
      return;
    }
    const g = gen;
    stall = true;
    r.then((token) => {
      if (g !== gen) {
        closeToken(token);
        return;
      }
      h.token = token;
      h.ok = true;
      resume();
    }, (e) => {
      if (g !== gen)
        return;
      broken(h, handle, `open failed: ${e}`);
      resume();
    });
  }
  const imports = {
    env: {
      js_send: (ptr, len) => sendOut(new Uint8Array(ex.memory.buffer, ptr, len).slice()),
      js_log: (ptr, len) => log(str(ptr, len)),
      js_set_title: (conn, surface, ptr, len) => emit({ type: "title", conn: conn >>> 0, surface, title: str(ptr, len) }),
      js_set_app_id: (conn, surface, ptr, len) => emit({ type: "app-id", conn: conn >>> 0, surface, appId: str(ptr, len) }),
      js_size_limits: (conn, surface, minW, minH, maxW, maxH) => emit({ type: "size-limits", conn: conn >>> 0, surface, minW, minH, maxW, maxH }),
      js_decoration: (conn, surface, decorated) => emit({ type: "decoration", conn: conn >>> 0, surface, decorated: decorated !== 0 }),
      js_configure: (conn, surface, serial, width, height, states, cause) => emit({
        type: "configure",
        conn: conn >>> 0,
        surface,
        serial: serial >>> 0,
        width,
        height,
        maximized: (states & 1) !== 0,
        fullscreen: (states & 2) !== 0,
        activated: (states & 4) !== 0,
        suspended: (states & 8) !== 0,
        tiled: states >>> 4 & 15,
        cause: cause >>> 0
      }),
      js_acked: (conn, surface, serial, width, height) => emit({ type: "acked", conn: conn >>> 0, surface, serial: serial >>> 0, width, height }),
      js_conn_close: (conn) => {
        conn >>>= 0;
        conns.delete(conn);
        touchConns.delete(conn);
        for (const key of stale)
          if (key.startsWith(`${conn}:`))
            stale.delete(key);
        for (const key of placed.keys())
          if (key.startsWith(`${conn}:`))
            placed.delete(key);
        if (pending && pending.conn === conn)
          pending = null;
        closeHandles((h) => h.conn === conn);
        emit({ type: "disconnect", conn });
      },
      js_surface_event: (conn, surface, value) => {
        conn >>>= 0;
        if (value >>> 0 === SURFACE_DESTROYED2) {
          stale.delete(`${conn}:${surface}`);
          placed.delete(`${conn}:${surface}`);
          emit({ type: "destroy", conn, surface });
        } else {
          if (value !== ROLE_SUBSURFACE && value !== ROLE_POPUP)
            placed.delete(`${conn}:${surface}`);
          const root = ex.wland_surface_root(conn, surface);
          emit({
            type: "surface",
            conn,
            surface,
            role: value,
            root,
            parent: ex.wland_surface_parent(conn, surface) >>> 0,
            z: ex.wland_surface_z(conn, surface)
          });
        }
      },
      js_cursor_shape: (conn, shape) => emit({ type: "cursor", conn: conn >>> 0, cursor: CURSORS[shape] ?? "default", surface: 0, hotspotX: 0, hotspotY: 0 }),
      js_cursor_surface: (conn, surface, hotspotX, hotspotY) => emit({ type: "cursor", conn: conn >>> 0, cursor: surface ? "default" : "none", surface: surface >>> 0, hotspotX, hotspotY }),
      js_text_input: (conn, active, x, y, width, height) => emit({ type: "text-input", conn: conn >>> 0, active: active !== 0, x, y, width, height }),
      js_pointer_lock: (conn, surface) => emit({ type: "pointer-lock", conn: conn >>> 0, surface: surface >>> 0 }),
      js_touch_bound: (conn, bound) => {
        conn >>>= 0;
        if (bound)
          touchConns.add(conn);
        else
          touchConns.delete(conn);
        emit({ type: "touch-bound", conn, bound: bound !== 0 });
      },
      js_input_region: (conn, surface, infinite, ptr, n) => emit({
        type: "input-region",
        conn: conn >>> 0,
        surface,
        region: infinite ? null : new Int32Array(ex.memory.buffer, ptr, n * 4).slice()
      }),
      js_drag_action: (action) => {
        dragAct = action >>> 0;
        emit({ type: "drag-action", action: dragAct });
      },
      js_interactive: (conn, surface, kind, value) => {
        conn >>>= 0;
        switch (kind) {
          case 0:
            emit({ type: "move", conn, surface });
            break;
          case 1:
            emit({ type: "resize", conn, surface, edges: value });
            break;
          case 2:
            emit({ type: "maximize", conn, surface, maximized: true });
            break;
          case 3:
            emit({ type: "maximize", conn, surface, maximized: false });
            break;
          case 4:
            emit({ type: "drag-start", conn, surface, icon: value });
            break;
          case 5:
            emit({ type: "drag-end" });
            break;
          case 6:
            emit({ type: "fullscreen", conn, surface, fullscreen: true });
            break;
          case 7:
            emit({ type: "fullscreen", conn, surface, fullscreen: false });
            break;
          case 8:
            emit({ type: "minimize", conn, surface, minimized: true });
            break;
          case 9:
            emit({ type: "minimize", conn, surface, minimized: false });
            break;
        }
      },
      js_selection: (conn, ptr, len, source = 0) => {
        conn >>>= 0;
        const dataControl = source >>> 0 === 1;
        const mimes = len ? str(ptr, len).split("\x00") : [];
        if (conn !== 0 || !mimes.length)
          ownSelection = null;
        selection = dataControl ? { conn, mimes, dataControl: true } : { conn, mimes };
        emit(dataControl ? { type: "selection", conn, mimes: [...mimes], dataControl: true } : { type: "selection", conn, mimes: [...mimes] });
      },
      js_selection_data: (id, status, ptr, len) => {
        const rd = selectionReads.get(id >>> 0);
        if (!rd)
          return;
        selectionReads.delete(id >>> 0);
        clearTimeout(rd.timer);
        rd.resolve(status === 0 ? new Uint8Array(ex.memory.buffer, ptr, len).slice() : null);
      },
      js_handle_open: (conn, handle, kind, a, b, offset, size) => handleOpen(conn >>> 0, handle >>> 0, kind, a >>> 0, b >>> 0, offset, size),
      js_handle_close: (conn, handle) => {
        const h = handles.get(handle >>> 0);
        if (!h || h.conn !== conn >>> 0)
          return;
        handles.delete(handle >>> 0);
        if (h.ok)
          closeToken(h.token);
      }
    }
  };
  function sendOut(bytes) {
    if (!live)
      return;
    stats.bytesOut += bytes.length;
    link.send(bytes);
  }
  ex = real = await instantiate(options.wasm ?? new URL("wland.wasm", import.meta.url), imports);
  const version = ex.wland_version();
  function enterSession(id) {
    session = { id };
    ex = createRemoteCore({
      real,
      env: imports.env,
      send: sendOut,
      frameLen,
      log,
      synced: () => emit({ type: "synced" }),
      locks: real.wland_keyboard_locks_state()
    });
    bridge = true;
    extBuffers = false;
    run(ex.wland_init, output.scale, output.scale120, decorations);
    run(ex.wland_set_gpu_source, gpuMask & 1);
    if (output.width > 0 && output.height > 0)
      run(ex.wland_desktop_size, output.width, output.height);
    if (bounds.some((v) => v > 0))
      run(ex.wland_set_bounds, bounds[0], bounds[1], bounds[2], bounds[3]);
    if (output.suspended)
      run(ex.wland_set_suspended, 1);
    if (locks >= 0)
      run(ex.wland_keyboard_locks, locks);
  }
  let scratch = 0, scratchLen = 0;
  function toWasm(src, start, end) {
    const len = end - start;
    if (len > scratchLen) {
      if (scratch)
        ex.wland_free(scratch, scratchLen);
      scratchLen = Math.max(len, scratchLen * 2, 64 * 1024);
      scratch = ex.wland_alloc(scratchLen);
      if (!scratch) {
        scratchLen = 0;
        log("wland_alloc failed");
        return 0;
      }
    }
    new Uint8Array(ex.memory.buffer, scratch, len).set(src.subarray(start, end));
    return scratch;
  }
  function commit(conn, surface, width, height, format, stride, damage, pixels, extra) {
    ex.wland_note_buffer_size(conn, surface, width, height);
    let logicalWidth = ex.wland_surface_view_w(conn, surface);
    let logicalHeight = ex.wland_surface_view_h(conn, surface);
    if (!(logicalWidth > 0 && logicalHeight > 0)) {
      const s = ex.wland_surface_scale(conn, surface) || 1;
      logicalWidth = width / s;
      logicalHeight = height / s;
    }
    stats.commits++;
    if (format === "gpu" && (!extra || extra.image == null))
      stale.add(`${conn}:${surface}`);
    else
      stale.delete(`${conn}:${surface}`);
    const root = ex.wland_surface_root(conn, surface);
    const state = ex.wland_toplevel_state(conn, root);
    const g = new Int32Array(ex.memory.buffer, ex.wland_window_geometry(conn, root), 4);
    const role = ex.wland_surface_role(conn, surface);
    const x = ex.wland_surface_abs_x(conn, surface), y = ex.wland_surface_abs_y(conn, surface);
    const z = ex.wland_surface_z(conn, surface);
    if (role === ROLE_SUBSURFACE || role === ROLE_POPUP)
      placed.set(`${conn}:${surface}`, { conn, surface, x, y, z });
    else
      placed.delete(`${conn}:${surface}`);
    emit({
      type: "commit",
      conn,
      surface,
      role,
      root,
      parent: ex.wland_surface_parent(conn, surface) >>> 0,
      z,
      geometry: { x: g[0], y: g[1], width: g[2], height: g[3] },
      x,
      y,
      maximized: (state & 1) !== 0,
      fullscreen: (state & 2) !== 0,
      minimized: (state & 4) !== 0,
      width,
      height,
      logicalWidth,
      logicalHeight,
      format,
      stride,
      damage,
      pixels,
      ...extra
    });
  }
  function reposition() {
    if (!ex.wland_take_positions_dirty())
      return;
    let place = null;
    for (const p of placed.values()) {
      const at = ex.wland_surface_place(p.conn, p.surface);
      if (!place || place.buffer !== ex.memory.buffer)
        place = new Int32Array(ex.memory.buffer, at, 3);
      const x = place[0], y = place[1], z = place[2];
      if (x === p.x && y === p.y && z === p.z)
        continue;
      p.x = x;
      p.y = y;
      p.z = z;
      emit({ type: "position", conn: p.conn, surface: p.surface, x, y, z });
    }
  }
  function commitBuffer(dv, base) {
    const conn = dv.getUint32(base + 1, true), surface = dv.getUint32(base + 5, true);
    const width = dv.getUint32(base + 9, true), height = dv.getUint32(base + 13, true);
    const n = dv.getUint32(base + 17, true);
    const damage = new Int32Array(n * 4);
    for (let i = 0;i < n * 4; i++)
      damage[i] = dv.getInt32(base + BUFFER_HEADER + i * 4, true);
    let len = 0;
    for (let i = 0;i < n; i++)
      len += damage[i * 4 + 2] * damage[i * 4 + 3] * 4;
    const pixOff = base + BUFFER_HEADER + n * 16;
    if (pixOff + len > dv.byteLength || damage.some((v, i) => i % 4 >= 2 && v <= 0)) {
      log(`bad BUFFER frame c${conn}s${surface}: ${n} rects, ${len} bytes`);
      return;
    }
    commit(conn, surface, width, height, "rgba", 0, damage, new Uint8Array(dv.buffer, dv.byteOffset + pixOff, len));
  }
  function commitCompressed(bytes, off, len) {
    const ptr = toWasm(bytes, off, off + len);
    if (!ptr)
      return;
    const out = ex.wland_decode_buffer(ptr, len);
    if (out)
      commitBuffer(new DataView(ex.memory.buffer), out);
    else
      log("BUFFER_LZ decode failed");
  }
  let stage = new Uint8Array(0);
  let asyncSource = false;
  let wstage = 0, wstageLen = 0;
  const ack = (conn, serial) => run(ex.wland_commit_ack, conn, serial);
  function onCommit(bytes, off, len) {
    const ptr = toWasm(bytes, off, off + len);
    const p = ptr ? ex.wland_commit_notice(ptr, len) : 0;
    if (!p) {
      log(`bad COMMIT frame (${len} bytes): not acked`);
      return;
    }
    const w = new Uint32Array(ex.memory.buffer, p, NOTICE_WORDS);
    const conn = w[0], surface = w[1], serial = w[2], kind = w[3], n = w[4];
    if (kind !== 1 && kind !== 2 && kind !== 3)
      return missed(conn, surface, serial);
    let damage;
    if (stale.has(`${conn}:${surface}`)) {
      damage = kind === 2 ? Int32Array.of(0, 0, w[6], w[7]) : Int32Array.of(0, 0, w[7], w[8]);
    } else
      damage = new Int32Array(ex.memory.buffer, p + NOTICE_WORDS * 4, n * 4).slice();
    if (kind === 2) {
      const ref = {
        kind: "virtgpu",
        resource: w[5],
        width: w[6],
        height: w[7],
        format: w[8],
        flags: w[9],
        offset: w[10],
        stride: w[11],
        modifier: BigInt(w[13]) << 32n | BigInt(w[12])
      };
      return gpuCommit(conn, surface, serial, { gpu: ref }, damage);
    }
    if (kind === 3) {
      const ref = {
        id: BigInt(w[6]) << 32n | BigInt(w[5]),
        width: w[7],
        height: w[8],
        format: w[9],
        flags: w[10]
      };
      return gpuCommit(conn, surface, serial, { external: ref }, damage);
    }
    const handle = w[5], offset = w[6], width = w[7], height = w[8], stride = w[9], format = w[10];
    const h = handles.get(handle);
    if (!h || h.conn !== conn || !h.ok) {
      log(`COMMIT c${conn} serial ${serial}: handle ${handle} ${h && h.conn === conn ? "broken" : "not open"}, not presented`);
      return missed(conn, surface, serial);
    }
    if (offset + stride * height > h.size) {
      log(`COMMIT c${conn} serial ${serial}: buffer past the end of handle ${handle}, not presented`);
      return missed(conn, surface, serial);
    }
    const size = (height - 1) * stride + width * 4;
    const c = { conn, surface, serial, width, height, stride, format, damage, size };
    const src = buffers;
    if (src.view && viewCommit(c, h.token, offset))
      return;
    if (!growStage(c))
      return;
    if (src.readv)
      readBatch(c, h.token, offset);
    else
      readSpans(c, h.token, offset, spansOf(damage, stride, asyncSource), 0);
  }
  function growStage(c) {
    if (stage.length >= c.size)
      return true;
    try {
      stage = new Uint8Array(Math.max(c.size, Math.ceil(stage.length * 1.5)));
      return true;
    } catch {
      log(`COMMIT c${c.conn} serial ${c.serial}: no memory for ${c.size} bytes, not presented`);
      missed(c.conn, c.surface, c.serial);
      return false;
    }
  }
  function viewCommit(c, token, base) {
    let v;
    try {
      v = buffers.view(token, base, c.size);
    } catch (e) {
      readFailed(c, e);
      return true;
    }
    if (v == null)
      return false;
    const views = ArrayBuffer.isView(v) ? [v] : v;
    let total = 0;
    for (const part of views)
      total += part.length;
    if (total !== c.size) {
      readFailed(c, `view: ${total} bytes for a ${c.size}-byte buffer`);
      return true;
    }
    if (views.length === 1) {
      present(c, views[0]);
      return true;
    }
    if (!growStage(c))
      return true;
    const spans = spansOf(c.damage, c.stride, false);
    let k = 0, at = 0;
    for (let i = 0;i < spans.length; i += 2) {
      let pos = spans[i];
      const end = spans[i + 1];
      while (pos < end) {
        while (pos >= at + views[k].length)
          at += views[k++].length;
        const n = Math.min(end, at + views[k].length) - pos;
        stage.set(views[k].subarray(pos - at, pos - at + n), pos);
        pos += n;
      }
    }
    present(c, stage);
    return true;
  }
  function readBatch(c, token, base) {
    const spans = spansOf(c.damage, c.stride, false);
    const reads = [];
    for (let i = 0;i < spans.length; i += 2) {
      reads.push({ offset: base + spans[i], dst: stage.subarray(spans[i], spans[i + 1]) });
    }
    let r;
    try {
      r = buffers.readv(token, reads);
    } catch (e) {
      return readFailed(c, e);
    }
    if (!thenable(r))
      return present(c, stage);
    pendingRead(c, token, r, () => {
      present(c, stage);
      return true;
    });
  }
  function readSpans(c, token, base, spans, i) {
    for (;i < spans.length; i += 2) {
      const start = spans[i], end = spans[i + 1];
      let r;
      try {
        r = buffers.read(token, base + start, stage.subarray(start, end));
      } catch (e) {
        readFailed(c, e);
        return true;
      }
      if (thenable(r)) {
        asyncSource = true;
        const next = i + 2;
        pendingRead(c, token, r, () => readSpans(c, token, base, spans, next));
        return false;
      }
    }
    present(c, stage);
    return true;
  }
  function pendingRead(c, token, r, more) {
    const g = gen;
    stall = true;
    const rd = { token, close: false };
    reading.add(rd);
    const settled = () => {
      reading.delete(rd);
      if (rd.close)
        closeToken(token);
      return rd.close;
    };
    r.then(() => {
      const closed = settled();
      if (g !== gen)
        return;
      if (closed)
        readFailed(c, "handle closed");
      else if (!more())
        return;
      resume();
    }, (e) => {
      settled();
      if (g !== gen)
        return;
      readFailed(c, e);
      resume();
    });
  }
  function readFailed(c, e) {
    log(`COMMIT c${c.conn} serial ${c.serial}: read failed (${e}), not presented`);
    missed(c.conn, c.surface, c.serial);
  }
  function missed(conn, surface, serial) {
    stale.add(`${conn}:${surface}`);
    ack(conn, serial);
  }
  function present(c, src) {
    const { conn, surface, serial, width, height, damage } = c;
    if (!wantRgba) {
      commit(conn, surface, width, height, c.format === WL_SHM_ARGB8888 ? "bgra" : "bgrx", c.stride, damage, src.subarray(0, c.size));
    } else {
      const pixels = swizzle(c, src);
      if (pixels)
        commit(conn, surface, width, height, "rgba", 0, damage, pixels);
      else
        stale.add(`${conn}:${surface}`);
    }
    ack(conn, serial);
  }
  function gpuCommit(conn, surface, serial, ref, damage) {
    const ext = ref.external;
    if (ext ? !(gpuMask & 2) : !(gpuMask & 1)) {
      if (ext ? !extWarned : !gpuWarned) {
        if (ext)
          extWarned = true;
        else
          gpuWarned = true;
        emit({
          type: "error",
          detail: ext ? "external buffers (COMMIT kind external) from the relay, but this engine's gpu source has no resolveExternal: their surfaces show nothing" : "GPU buffers (COMMIT kind virtgpu) from the relay, but this engine has no gpu source with resolve: their surfaces show nothing"
        });
      }
      return gpuPresent(conn, surface, serial, ref, damage, null);
    }
    const what = ext ? `resolveExternal of id 0x${ext.id.toString(16)}` : `gpu resolve of resource ${ref.gpu.resource}`;
    const info = { conn, surface, damage };
    let r;
    try {
      r = ext ? gpu.resolveExternal(ext, info) : gpu.resolve(ref.gpu, info);
    } catch (e) {
      log(`COMMIT c${conn} serial ${serial}: ${what} failed (${e})`);
      r = null;
    }
    if (!thenable(r))
      return gpuPresent(conn, surface, serial, ref, damage, r ?? null);
    const g = gen;
    stall = true;
    r.then((image) => {
      if (g !== gen) {
        if (image != null)
          gpuRelease(image);
        return;
      }
      gpuPresent(conn, surface, serial, ref, damage, image ?? null);
      resume();
    }, (e) => {
      if (g !== gen)
        return;
      log(`COMMIT c${conn} serial ${serial}: ${what} failed (${e})`);
      gpuPresent(conn, surface, serial, ref, damage, null);
      resume();
    });
  }
  function gpuPresent(conn, surface, serial, ref, damage, image) {
    const { width, height } = ref.external ?? ref.gpu;
    commit(conn, surface, width, height, "gpu", 0, damage, EMPTY, { ...ref, image });
    if (image !== null)
      gpuRelease(image);
    ack(conn, serial);
  }
  function gpuRelease(image) {
    if (!gpu || !gpu.release)
      return;
    try {
      gpu.release(image);
    } catch (e) {
      emit({ type: "error", detail: `gpu source release: ${e}` });
    }
  }
  function swizzle(c, src) {
    const { damage, stride } = c;
    let total = 0;
    for (let i = 0;i < damage.length; i += 4)
      total += damage[i + 2] * damage[i + 3] * 4;
    if (total > wstageLen) {
      if (wstage)
        ex.wland_free(wstage, wstageLen);
      wstageLen = Math.max(total, Math.ceil(wstageLen * 1.5));
      wstage = ex.wland_alloc(wstageLen);
      if (!wstage) {
        wstageLen = 0;
        log("wland_alloc failed (swizzle)");
        return null;
      }
    }
    const mem = new Uint8Array(ex.memory.buffer);
    const opaque = c.format === WL_SHM_ARGB8888 ? 0 : 1;
    let out = wstage;
    for (let i = 0;i < damage.length; i += 4) {
      const x = damage[i], y = damage[i + 1], w = damage[i + 2], h = damage[i + 3];
      const row = w * 4, at = y * stride + x * 4;
      if (row === stride)
        mem.set(src.subarray(at, at + row * h), out);
      else
        for (let r = 0;r < h; r++)
          mem.set(src.subarray(at + r * stride, at + r * stride + row), out + r * row);
      ex.wland_swizzle(out, row, out, w, h, opaque);
      out += row * h;
    }
    return new Uint8Array(ex.memory.buffer, wstage, total);
  }
  const inbox = [];
  let pos = 0;
  let pumping = false;
  function onMessage(data) {
    stats.bytesIn += data.byteLength;
    inbox.push(data);
    pump();
  }
  function resume() {
    stall = false;
    pump();
  }
  function pump() {
    if (pumping || stall || depth > 0 || draining)
      return;
    pumping = true;
    try {
      while (inbox.length && !stall) {
        if (walk(inbox[0])) {
          inbox.shift();
          pos = 0;
        }
      }
    } finally {
      pumping = false;
    }
  }
  function walk(data) {
    const bytes = new Uint8Array(data);
    const dv = new DataView(data);
    const total = data.byteLength;
    const g = gen;
    let off = pos, span = -1;
    const toCore = (end) => {
      const p = toWasm(bytes, span, end), n = end - span;
      if (p)
        run(() => {
          ex.wland_on_frame(p, n);
          if (bridge === null || extBuffers === null)
            noteFeatures();
        });
      span = -1;
    };
    while (off < total) {
      const len = frameLen(dv, off, total);
      if (len <= 0 || off + len > total) {
        if (span >= 0)
          toCore(off);
        log(`bad frame at ${off} (${total}B message): rest dropped`);
        break;
      }
      const t = bytes[off];
      if (t !== FRAME_FEATURE2)
        linkSettled = true;
      if (t === FRAME_BUFFER || t === FRAME_BUFFER_LZ || t === FRAME_COMMIT) {
        if (span >= 0)
          toCore(off);
        if (g !== gen)
          return false;
        if (t === FRAME_BUFFER)
          commitBuffer(dv, off);
        else if (t === FRAME_BUFFER_LZ)
          commitCompressed(bytes, off, len);
        else
          onCommit(bytes, off, len);
        off += len;
      } else if (t === FRAME_FEATURE2 && dv.getUint32(off + 1, true) === FEATURE_SESSION && ex === real) {
        if (span >= 0)
          toCore(off);
        if (g !== gen)
          return false;
        if (linkSettled)
          log("FEATURE session after the link's first frames: ignored (still passthrough)");
        else {
          if (len < 17)
            log(`FEATURE session with ${len - 9} bytes (wants a u64 id): id 0`);
          enterSession(sessionId(dv, off, len));
        }
        off += len;
      } else if ((t === FRAME_EVENT || t === FRAME_SURFACE || t === FRAME_CALL) && ex === real) {
        if (span >= 0)
          toCore(off);
        if (!strayLogged) {
          strayLogged = true;
          log(`frame type 0x${t.toString(16)} on a passthrough link: skipped`);
        }
        off += len;
      } else {
        if (span < 0)
          span = off;
        if (t === FRAME_CONN_OPEN2)
          conns.add(dv.getUint32(off + 1, true));
        off += len;
        if (t === FRAME_HANDLE_OPEN2)
          toCore(off);
      }
      if (g !== gen)
        return false;
      if (stall) {
        pos = off;
        return off >= total;
      }
    }
    if (span >= 0)
      toCore(off);
    if (g !== gen)
      return false;
    if (placed.size)
      reposition();
    return true;
  }
  let pending = null;
  function flushMotion(ordered) {
    if (!pending)
      return;
    if (!ordered && link.bufferedAmount > BACKPRESSURE_BYTES) {
      stats.backpressured++;
      return;
    }
    const m = pending;
    pending = null;
    stats.sentMotions++;
    run(ex.wland_pointer_motion, m.conn, m.time, fixed(m.x), fixed(m.y), fixed(m.dx), fixed(m.dy), fixed(m.dxu), fixed(m.dyu), m.utime);
  }
  const call = (fn, pointer = false) => (...args) => {
    if (!live)
      return;
    if (pointer)
      flushMotion(true);
    run(fn, ...args);
  };
  let lastCause = 0;
  const caused = (fn) => {
    if (!live)
      return 0;
    const t = lastCause = lastCause >= 2147483647 ? 1 : lastCause + 1;
    run(fn, t);
    return t;
  };
  function withUtf8(text, fn) {
    inWasm(enc.encode(text), fn);
  }
  function inWasm(bytes, fn, pointer = false) {
    if (pointer)
      flushMotion(true);
    const size = Math.max(1, bytes.length);
    const ptr = ex.wland_alloc(size);
    if (!ptr)
      return;
    new Uint8Array(ex.memory.buffer, ptr, bytes.length).set(bytes);
    try {
      fn(ptr, bytes.length);
    } finally {
      ex.wland_free(ptr, size);
    }
  }
  function packEntries(data) {
    const groups = new Map;
    for (const [mime, value] of Object.entries(data)) {
      if (typeof value !== "string" && !(value instanceof Uint8Array))
        return null;
      const list = groups.get(value);
      if (list)
        list.push(mime);
      else
        groups.set(value, [mime]);
    }
    const parts = [];
    const own = new Map;
    const u32 = (n) => {
      const b = new Uint8Array(4);
      new DataView(b.buffer).setUint32(0, n, true);
      return b;
    };
    for (const [value, mimes] of groups) {
      const bytes = typeof value === "string" ? enc.encode(value) : value;
      mimes.forEach((mime, i) => {
        const m = enc.encode(mime);
        parts.push(u32(m.length), m);
        if (i === 0)
          parts.push(u32(bytes.length), bytes);
        else
          parts.push(u32(4294967295));
        own.set(mime, bytes.slice());
      });
    }
    let total = 0;
    for (const p of parts)
      total += p.length;
    const out = new Uint8Array(total);
    let off = 0;
    for (const p of parts) {
      out.set(p, off);
      off += p.length;
    }
    return { bytes: out, own };
  }
  const callbacks = {
    onOpen() {
      if (disposed)
        return;
      if (live)
        saveLocks();
      live = true;
      ex = real;
      session = null;
      linkSettled = false;
      strayLogged = false;
      selection = { conn: 0, mimes: [] };
      ownSelection = null;
      dragAct = 0;
      bridge = null;
      noBridgeLogged = false;
      extBuffers = null;
      gpuWarned = extWarned = false;
      stale.clear();
      placed.clear();
      touchConns.clear();
      run(ex.wland_set_gpu_source, gpuMask);
      run(ex.wland_init, output.scale, output.scale120, decorations);
      if (output.width > 0 && output.height > 0)
        run(ex.wland_desktop_size, output.width, output.height);
      if (bounds.some((v) => v > 0))
        run(ex.wland_set_bounds, bounds[0], bounds[1], bounds[2], bounds[3]);
      if (output.suspended)
        run(ex.wland_set_suspended, 1);
      if (locks >= 0)
        run(ex.wland_keyboard_locks, locks);
      emit({ type: "open" });
    },
    onMessage(data) {
      if (!disposed)
        onMessage(data);
    },
    onError(detail) {
      if (!disposed)
        emit({ type: "error", detail });
    },
    onClose(info) {
      if (disposed)
        return;
      if (live)
        saveLocks();
      halt();
      session = null;
      for (const conn of [...conns]) {
        const f = new Uint8Array(5);
        f[0] = FRAME_CONN_CLOSE2;
        new DataView(f.buffer).setUint32(1, conn, true);
        const p = toWasm(f, 0, 5);
        if (p)
          run(ex.wland_on_frame, p, 5);
      }
      conns.clear();
      touchConns.clear();
      closeHandles(() => true);
      ex = real;
      if (selection.conn || selection.mimes.length) {
        selection = { conn: 0, mimes: [] };
        emit({ type: "selection", conn: 0, mimes: [] });
      }
      emit({ type: "close", takenOver: !!(info && info.takenOver) });
    }
  };
  function noteFeatures() {
    if (bridge === null) {
      const s = ex.wland_selection_bridged() >>> 0;
      if (s !== 2)
        bridge = s === 1;
    }
    if (extBuffers === null) {
      const s = ex.wland_external_buffers() >>> 0;
      if (s !== 2)
        extBuffers = s === 1;
    }
  }
  const bridged = () => live ? bridge : null;
  function saveLocks() {
    locks = ex.wland_keyboard_locks_state() & 3;
  }
  function halt() {
    live = false;
    pending = null;
    for (const rd of selectionReads.values()) {
      clearTimeout(rd.timer);
      rd.resolve(null);
    }
    selectionReads.clear();
    ownSelection = null;
    dragAct = 0;
    gen++;
    stall = false;
    inbox.length = 0;
    pos = 0;
    if (reading.size)
      stage = new Uint8Array(0);
  }
  const engine = {
    version,
    stats,
    start() {
      if (!disposed)
        link.start(callbacks);
    },
    dispose() {
      if (disposed)
        return;
      disposed = true;
      halt();
      conns.clear();
      closeHandles(() => true);
      queue.length = 0;
      if (typeof link.close === "function")
        link.close();
    },
    setScale(scale, scale120) {
      output.scale = Math.max(1, Math.min(4, Math.round(scale)));
      output.scale120 = Math.max(1, Math.round(scale120));
      if (live)
        run(ex.wland_set_dpr, output.scale, output.scale120);
    },
    setOutput(width, height) {
      output.width = Math.round(width);
      output.height = Math.round(height);
      if (live)
        run(ex.wland_desktop_size, output.width, output.height);
    },
    setSuspended(suspended) {
      output.suspended = !!suspended;
      if (live)
        run(ex.wland_set_suspended, output.suspended ? 1 : 0);
    },
    setBounds(width, height, decoratedWidth = 0, decoratedHeight = 0) {
      const pair = (w, h) => {
        const rw = Math.round(w) || 0, rh = Math.round(h) || 0;
        return rw > 0 && rh > 0 ? [rw, rh] : [0, 0];
      };
      const next = [...pair(width, height), ...pair(decoratedWidth, decoratedHeight)];
      if (next.every((v, i) => v === bounds[i]))
        return;
      bounds.splice(0, 4, ...next);
      if (live)
        run(ex.wland_set_bounds, bounds[0], bounds[1], bounds[2], bounds[3]);
    },
    tick(time, refresh) {
      if (!live)
        return;
      flushMotion(false);
      if (stall)
        return;
      const display = refresh !== undefined;
      const age = display ? performance.now() - time : 0;
      const ageUs = age > 0 && age < 1000 ? Math.round(age * 1000) : 0;
      const refreshNs = display && refresh > 0 && refresh < 1000 ? Math.round(refresh * 1e6) : 0;
      run(ex.wland_tick, time >>> 0, ageUs, refreshNs, display ? 1 : 0);
    },
    pointerMotion(conn, time, x, y, relative) {
      if (!live)
        return;
      stats.motions++;
      if (pending && pending.conn !== conn)
        flushMotion(true);
      const dx = relative ? relative.dx || 0 : 0, dy = relative ? relative.dy || 0 : 0;
      const dxu = relative ? relative.dxUnaccel ?? dx : 0, dyu = relative ? relative.dyUnaccel ?? dy : 0;
      const utime = relative && Number.isFinite(relative.time) ? relative.time : time * 1000;
      if (!pending)
        pending = { conn, time: 0, x: 0, y: 0, dx: 0, dy: 0, dxu: 0, dyu: 0, utime: 0 };
      pending.time = time >>> 0;
      pending.x = x;
      pending.y = y;
      pending.dx += dx;
      pending.dy += dy;
      pending.dxu += dxu;
      pending.dyu += dyu;
      pending.utime = Math.max(0, Math.round(utime));
    },
    pointerEnter: call((conn, surface, x, y) => ex.wland_pointer_enter(conn, surface, fixed(x), fixed(y)), true),
    pointerLeave: call((conn) => ex.wland_pointer_leave(conn), true),
    pointerButton: call((conn, time, button, pressed) => ex.wland_pointer_button(conn, time >>> 0, button, pressed ? 1 : 0), true),
    pointerAxis: call((conn, time, axis, value, value120) => ex.wland_pointer_axis(conn, time >>> 0, axis, fixed(value), value120), true),
    touchDown: call((conn, time, surface, id, x, y) => ex.wland_touch_down(conn, time >>> 0, surface, id | 0, fixed(x), fixed(y)), true),
    touchMotion: call((conn, time, id, x, y) => ex.wland_touch_motion(conn, time >>> 0, id | 0, fixed(x), fixed(y)), true),
    touchUp: call((conn, time, id) => ex.wland_touch_up(conn, time >>> 0, id | 0), true),
    touchFrame: call((conn) => ex.wland_touch_frame(conn), true),
    touchCancel: call((conn) => ex.wland_touch_cancel(conn), true),
    touchBound: (conn) => live && touchConns.has(conn >>> 0),
    pointerLockGranted: call((conn, surface) => ex.wland_pointer_lock_granted(conn, surface), true),
    pointerLockLost: call((conn) => ex.wland_pointer_lock_lost(conn), true),
    keyboardEnter: call((conn, surface) => ex.wland_keyboard_enter(conn, surface)),
    keyboardLeave: call((conn) => ex.wland_keyboard_leave(conn)),
    key: call((conn, time, code, pressed) => ex.wland_key(conn, time >>> 0, code, pressed ? 1 : 0)),
    keyboardLocks(capsLock, numLock) {
      locks = (capsLock ? 1 : 0) | (numLock ? 2 : 0);
      if (live)
        run(ex.wland_keyboard_locks, locks);
    },
    textInputPreedit: call((conn, text) => withUtf8(text, (ptr, len) => ex.wland_text_input_preedit(conn, ptr, len, len, len))),
    textInputCommit: call((conn, text) => withUtf8(text, (ptr, len) => ex.wland_text_input_commit_string(conn, ptr, len))),
    popupDismiss: call((conn, surface) => ex.wland_popup_dismiss(conn, surface), true),
    requestResize: (conn, surface, width, height) => caused((t) => ex.wland_request_resize(conn, surface, Math.round(width), Math.round(height), t)),
    setMaximized: (conn, surface, on) => caused((t) => ex.wland_set_maximized(conn, surface, on ? 1 : 0, t)),
    setFullscreen: (conn, surface, on) => caused((t) => ex.wland_set_fullscreen(conn, surface, on ? 1 : 0, t)),
    setTiled: (conn, surface, edges, width = 0, height = 0) => caused((t) => ex.wland_set_tiled(conn, surface, edges & 15, Math.round(width) || 0, Math.round(height) || 0, t)),
    setMinimized: call((conn, surface, on) => ex.wland_set_minimized(conn, surface, on ? 1 : 0), true),
    setVisible: call((conn, surface, on) => ex.wland_set_visible(conn, surface, on ? 1 : 0)),
    setWindowPosition: call((conn, surface, x, y) => ex.wland_set_window_position(conn, surface, Math.round(x) || 0, Math.round(y) || 0)),
    close: call((conn, surface) => ex.wland_close(conn, surface)),
    dragMotion: call((conn, surface, time, x, y) => ex.wland_drag_motion(conn, surface, time >>> 0, fixed(x), fixed(y)), true),
    dragDrop: call((later) => ex.wland_drag_drop(later ? 1 : 0), true),
    dragCancel: call(() => ex.wland_drag_cancel(), true),
    selection: () => selection.dataControl ? { conn: selection.conn, mimes: [...selection.mimes], dataControl: true } : { conn: selection.conn, mimes: [...selection.mimes] },
    selectionBridged: () => bridged(),
    externalBuffers: () => live ? extBuffers : null,
    session: () => live && session ? { id: session.id } : null,
    setSelection(data) {
      if (!live)
        return false;
      const b = bridged();
      if (b !== true) {
        if (b === false && !noBridgeLogged) {
          noBridgeLogged = true;
          log(`setSelection: ${NO_SELECTION_BRIDGE}; not set`);
        }
        return false;
      }
      if (data == null) {
        if (selection.conn !== 0 || !ownSelection)
          return true;
        run(ex.wland_set_selection, 0, 0);
        return true;
      }
      const packed = packEntries(data);
      if (!packed || !packed.bytes.length)
        return false;
      const prev = ownSelection;
      ownSelection = packed.own;
      let ok = 0;
      inWasm(packed.bytes, (ptr, len) => run(() => {
        ok = ex.wland_set_selection(ptr, len);
      }));
      if (ok !== 1)
        ownSelection = prev;
      return ok === 1;
    },
    dragBegin(mimes, actions = DND_COPY) {
      if (!live)
        return false;
      const b = bridged();
      if (b !== true) {
        if (b === false && !noBridgeLogged) {
          noBridgeLogged = true;
          log(`dragBegin: ${NO_SELECTION_BRIDGE}; not begun`);
        }
        return false;
      }
      if (!mimes.length || mimes.some((m) => !m || m.includes("\x00")))
        return false;
      let ok = 0;
      inWasm(enc.encode(mimes.join("\x00")), (ptr, len) => run(() => {
        ok = ex.wland_drag_begin(ptr, len, actions & (DND_COPY | DND_MOVE));
      }), true);
      return ok === 1;
    },
    dragData(data) {
      if (!live)
        return false;
      const packed = data == null ? { bytes: EMPTY } : packEntries(data);
      if (!packed)
        return false;
      let ok = 0;
      inWasm(packed.bytes, (ptr, len) => run(() => {
        ok = ex.wland_drag_data(ptr, len);
      }), true);
      return ok === 1;
    },
    dragAction: () => live ? dragAct : 0,
    readSelection(mime, options) {
      if (!live)
        return Promise.resolve(null);
      if (bridged() === false)
        return Promise.reject(new Error(NO_SELECTION_BRIDGE));
      if (selection.conn === 0) {
        const bytes = ownSelection?.get(mime);
        return Promise.resolve(bytes ? bytes.slice() : null);
      }
      const max = Math.max(0, Math.min(4294967295, Math.floor(options?.maxBytes ?? 16 * 1024 * 1024)));
      const timeout = options?.timeout ?? 5000;
      const id = nextRead++ >>> 0 || (nextRead = 2, 1);
      return new Promise((resolve) => {
        let asked = 0;
        withUtf8(mime, (ptr, len) => run(() => {
          asked = ex.wland_read_selection(ptr, len, id, max);
        }));
        if (!asked)
          return resolve(null);
        const timer = setTimeout(() => {
          if (selectionReads.delete(id))
            resolve(null);
        }, timeout);
        selectionReads.set(id, { resolve, timer });
      });
    }
  };
  return engine;
}
function nodeFs() {
  const proc = globalThis.process;
  return proc?.getBuiltinModule?.("node:fs/promises");
}
async function instantiate(src, imports) {
  let exports;
  if (src instanceof WebAssembly.Module)
    exports = (await WebAssembly.instantiate(src, imports)).exports;
  else if (src instanceof ArrayBuffer || ArrayBuffer.isView(src)) {
    exports = (await WebAssembly.instantiate(src, imports)).instance.exports;
  } else if (String(src).startsWith("file:") && nodeFs()) {
    exports = (await WebAssembly.instantiate(await nodeFs().readFile(new URL(src)), imports)).instance.exports;
  } else
    exports = (await WebAssembly.instantiateStreaming(fetch(src), imports)).instance.exports;
  return exports;
}
var MERGE_GAP = 4096;
function spansOf(damage, stride, single) {
  const n = damage.length / 4;
  const order = [];
  for (let i = 0;i < n; i++)
    order.push(i);
  const start = (i) => damage[i * 4 + 1] * stride + damage[i * 4] * 4;
  const end = (i) => (damage[i * 4 + 1] + damage[i * 4 + 3] - 1) * stride + (damage[i * 4] + damage[i * 4 + 2]) * 4;
  if (n > 1)
    order.sort((a, b) => start(a) - start(b));
  const out = [start(order[0]), end(order[0])];
  for (let k = 1;k < n; k++) {
    const s = start(order[k]), e = end(order[k]);
    if (single || s <= out[out.length - 1] + MERGE_GAP)
      out[out.length - 1] = Math.max(out[out.length - 1], e);
    else
      out.push(s, e);
  }
  return out;
}
function sessionId(dv, off, len) {
  return len >= 17 ? dv.getBigUint64(off + 9, true).toString(16).padStart(16, "0") : "0".repeat(16);
}
function frameLen(dv, off, total) {
  const room = total - off;
  const u32 = (at) => at + 4 <= total ? dv.getUint32(at, true) : -1;
  const t = dv.getUint8(off);
  switch (t) {
    case 1:
      return room < 9 ? -1 : 9 + u32(off + 5);
    case 3:
    case 4:
      return 5;
    case FRAME_BUFFER: {
      if (room < BUFFER_HEADER)
        return -1;
      const n = u32(off + 17);
      if (room < BUFFER_HEADER + n * 16)
        return -1;
      let len = BUFFER_HEADER + n * 16;
      for (let i = 0;i < n; i++) {
        const r = off + BUFFER_HEADER + i * 16;
        len += dv.getInt32(r + 8, true) * dv.getInt32(r + 12, true) * 4;
      }
      return len;
    }
    case 5: {
      const bl = u32(off + 9);
      if (bl < 0)
        return -1;
      const al = u32(off + 13 + bl);
      return al < 0 ? -1 : 13 + bl + 4 + al;
    }
    case 6:
      return 13;
    case FRAME_BUFFER_LZ: {
      const n = u32(off + 17);
      if (n < 0)
        return -1;
      const comp = u32(off + BUFFER_HEADER + n * 16 + 4);
      return comp < 0 ? -1 : BUFFER_HEADER + n * 16 + 8 + comp;
    }
    case FRAME_HANDLE_OPEN2:
      return room < 17 ? -1 : 17 + u32(off + 13);
    case 9:
    case 11:
      return 9;
    case 12:
      return room < 9 ? -1 : 9 + u32(off + 5);
    case 18:
      return 9;
    case FRAME_CALL:
    case FRAME_EVENT:
      return room < 7 ? -1 : 7 + u32(off + 3);
    case FRAME_SURFACE:
      return SURFACE_LEN;
    case FRAME_COMMIT:
      return room < 25 ? -1 : 25 + u32(off + 21) + u32(off + 13) * 16;
    default:
      return -1;
  }
}
export {
  DND_COPY,
  DND_MOVE,
  EDGE_BOTTOM,
  EDGE_LEFT,
  EDGE_RIGHT,
  EDGE_TOP,
  NO_SELECTION_BRIDGE,
  ROLE_CURSOR,
  ROLE_DND_ICON,
  ROLE_NONE,
  ROLE_POPUP,
  ROLE_SUBSURFACE,
  ROLE_TOPLEVEL,
  TEXT_MIMES,
  createEngine,
  createStreamLink,
  createWsLink,
  inRegion,
  readSelectionText,
  setSelectionText,
  stackOrder
};
