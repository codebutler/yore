// Wine-Assembly: JS host for the WASM x86 interpreter
// Win98Renderer is loaded from lib/renderer.js (included via <script> in index.html)

class WineAssembly {
  static SOURCE_VERSION = '148';

  constructor() {
    this.instance = null;
    this.memory = null;
    this.running = false;
    this.renderer = null;
    this.resourceJson = null;
    this.threadManager = null;
    this._wasmModule = null;
    this.stepsPerSlice = 100000;
    this.verbose = false;
    /** Comic Chat Chat Room List automation armed once per session. */
    this._comicRoomListArmed = false;
  }

  /**
   * Log the guest window tree (`[wine-tree]`) — hwnd, class, title, geometry,
   * visibility, parent. Armed by `armWindowTreeDump()` when the worker was
   * started with `cb.wine.treeDebug="1"`; the layout bugs in this app are all
   * "which window is where", so one dump beats a dozen guesses.
   */
  dumpWindowTree(tag) {
    if (!this.renderer || !this.renderer.windows) return;
    const wins = Object.values(this.renderer.windows).filter(Boolean);
    const rows = wins.map((w) => ({
      hwnd: (w.hwnd >>> 0).toString(16),
      cls: w.className || '',
      title: (w.title || '').slice(0, 28),
      geom: `${w.x | 0},${w.y | 0} ${w.w | 0}x${w.h | 0}`,
      vis: w.visible ? 1 : 0,
      child: w.isChild ? 1 : 0,
      parent: (w.parentHwnd >>> 0).toString(16),
    }));
    console.log('[wine-tree]', tag, rows.length, JSON.stringify(rows));
  }

  /** Periodic `dumpWindowTree` while the app boots (debug builds only). */
  armWindowTreeDump() {
    if (this._treeDumpArmed) return;
    this._treeDumpArmed = true;
    globalThis._ccWineDbg = true;
    globalThis._ccEipHist = new Map();
    globalThis._ccTextTally = new Map();
    // Guest-side send trace (see $send_trace in src/01-header.wat) — armed as
    // soon as the module is up, tallied in the log_i32 wrapper below.
    const armSendTrace = () => {
      const ex = this.instance && this.instance.exports;
      if (ex && ex.set_send_trace) ex.set_send_trace(1);
      else setTimeout(armSendTrace, 500);
    };
    setTimeout(armSendTrace, 500);
    let n = 0;
    const t = setInterval(() => {
      n++;
      this.dumpWindowTree('t' + n);
      if (n >= 20) clearInterval(t);
    }, 3000);
  }

  readString(ptr) {
    const bytes = new Uint8Array(this.memory.buffer);
    let str = '';
    for (let i = ptr; bytes[i] !== 0 && i < ptr + 1024; i++) {
      str += String.fromCharCode(bytes[i]);
    }
    return str;
  }

  primeAudio() {
    const AC = (typeof AudioContext !== 'undefined') ? AudioContext :
               (typeof webkitAudioContext !== 'undefined') ? webkitAudioContext : null;
    if (!AC) return null;
    if (!this._audioCtx) {
      try { this._audioCtx = new AC({ sampleRate: 44100 }); }
      catch (_) {
        try { this._audioCtx = new AC(); } catch (_) { this._audioCtx = null; }
      }
    }
    if (this._audioCtx && this._audioCtx.state === 'suspended') {
      try { this._audioCtx.resume(); } catch (_) {}
    }
    return this._audioCtx;
  }

  getImports(options) {
    const self = this;
    const opts = options || {};
    const ctx = {
      getMemory: () => self.memory.buffer,
      apiTable: self.apiTable,
      get renderer() { return self.renderer; },
      get resourceJson() { return self.resourceJson; },
      get dllResources() { return self.dllResources; },
      get exports() { return opts.exports || (self.instance ? self.instance.exports : null); },
      vfs: opts.vfs || null,
      sharedGdi: opts.sharedGdi || null,
      get _audioCtx() { return self._audioCtx; },
      set _audioCtx(v) { self._audioCtx = v; },
      readFile: (name) => {
        const baseName = name.replace(/^.*[\\\/]/, '');
        const lowerName = name.toLowerCase().replace(/\//g, '\\');
        const lowerBase = baseName.toLowerCase();
        const vfs = ctx.vfs || (self._helpCtx && self._helpCtx.vfs);
        if (vfs && vfs.files) {
          const candidates = [
            lowerName,
            'c:\\' + lowerName.replace(/^\\+/, ''),
            'c:\\' + lowerBase,
          ];
          for (const p of candidates) {
            const entry = vfs.files.get(p);
            if (entry && entry.data) return entry.data;
          }
          for (const [p, entry] of vfs.files) {
            if (String(p).split('\\').pop() === lowerBase && entry && entry.data) return entry.data;
          }
        }
        try {
          const xhr = new XMLHttpRequest();
          const exeDir = self._exeUrl ? self._exeUrl.replace(/[^\/\\]*$/, '') : '';
          const url = exeDir ? exeDir + baseName : 'binaries/' + baseName;
          xhr.open('GET', url, false);
          xhr.responseType = 'arraybuffer';
          xhr.send();
          if (xhr.status === 200) return new Uint8Array(xhr.response);
        } catch (_) {}
        return null;
      },
      onExit: (code) => {
        self.running = false;
        if (self.renderer) {
          if (self._multiApp) {
            self._removeAppWindows();
          } else {
            self.renderer._exited = true;
            self.renderer.windows = {};
          }
          self.renderer.repaint();
        }
      },
    };
    // Nested $wnd_send_message chunks call host.yield — pulse the shell
    // watchdog (Comic Chat PageView OnDraw can run for seconds).
    ctx.onYield = () => {
      if (typeof self.onSliceHeartbeat === 'function') self.onSliceHeartbeat();
    };
    if (!opts.detached) {
      self._helpCtx = ctx;
      self.hostCtx = ctx;
    }
    const base = createHostImports(ctx);
    ctx.sharedGdi = base.gdi;
    const h = base.host;

    // --- Browser-specific overrides ---
    h.log = (ptr, len) => {
      // Guest memory is a SharedArrayBuffer (threads); TextDecoder rejects a
      // shared-backed view — copy first (same fix as winsock cstr / draw_text).
      const bytes = new Uint8Array(self.memory.buffer).slice(ptr, ptr + (len || 0));
      const text = new TextDecoder().decode(bytes);
      // Comic Chat: after CreateRetainedPanel DIB, pin the next IAT entries —
      // OnDraw can wedge inside a host import with no further yields.
      if (globalThis._ccDibDoneAt) {
        if (!globalThis._ccPostDibApi) globalThis._ccPostDibApi = 0;
        if (globalThis._ccPostDibApi < 200 && text && text.length > 1) {
          console.log('[wine-post-dib-api]', globalThis._ccPostDibApi++, text);
        }
      }
      // Rolling ring of the last N real (host-dispatched) API names, so a
      // VC++ debug assert (h.message_box below) can print exactly what ran
      // right before it fired — every API dispatch calls $host_log with its
      // resolved name (09b-dispatch.wat), so this sees the true call order.
      // Gated behind cb.wine.treeDebug (globalThis._ccWineDbg) so normal
      // runs don't pay for an array push on every API call.
      if (globalThis._ccWineDbg && text && text.length > 1) {
        if (!self._apiRing) self._apiRing = [];
        self._apiRing.push(text);
        if (self._apiRing.length > 60) self._apiRing.shift();
      }
      if (self.verbose) {
        console.log('[wine-asm]', text);
        self.logToUI('[wine-asm] ' + text);
      }
    };
    h.log_i32 = (val) => {
      const v = val >>> 0;
      // Always surface ExitProcess-park + EndDialog + DoModal-handoff markers.
      // Also C0DE/57C0 api-id markers and small ordinals from ORD path.
      // 0xE217**** = Comic Chat / soft-hold diagnostics (DIV0, decode-cap,
      // prefix-cap, FD notify, …). Always surface — OnDraw wedges otherwise
      // look like silence after RealizePalette.
      // 0xC000**** = NTSTATUS from raise_exception (EIP + code follow 0xE21700E1);
      // without this the fault site was filtered and post-DIB hangs looked mute.
      if (v === 0xE2170029 || v === 0xE2170114 || v === 0xE2170115 || v === 0xE2170111
          || v === 0xE2170116 || v === 0xE2170117
          || v === 0xE2170118 || v === 0xE2170119 || v === 0xE217011A
          || v === 0xE217011C || v === 0xE217011D
          || (v >>> 16) === 0xE217
          || (v >>> 16) === 0xC000
          || (v >>> 16) === 0xC0DE || (v >>> 16) === 0x57C0
          || globalThis._ccDibDoneAt
          || v < 200 || self.verbose) {
        console.log('[wine-asm] i32:', '0x' + v.toString(16), v);
        self.logToUI('[wine-asm] i32: 0x' + v.toString(16));
      }
    };
    // Browser-only Open/Save common-dialog hooks. has_dom returns 1 so
    // $create_open_dialog renders the Upload / Download button.
    h.has_dom = () => 1;
    h.pick_file_upload = (dlgHwnd, destDirWa) => {
      // Native <input type="file"> picker. On selection, write the file
      // bytes into the VFS at "<destDir>\<picked.name>", then call the
      // opendlg_refresh_listbox export so WAT repopulates the listbox.
      const destDir = self.readString(destDirWa) || 'C:\\';
      const input = document.createElement('input');
      input.type = 'file';
      input.style.display = 'none';
      input.onchange = async (ev) => {
        const file = ev.target.files && ev.target.files[0];
        if (!file) return;
        const buf = new Uint8Array(await file.arrayBuffer());
        const vfs = self._helpCtx && self._helpCtx.vfs;
        if (vfs) {
          const fullPath = destDir.replace(/\\$/, '') + '\\' + file.name;
          vfs.files.set(fullPath.toLowerCase(), { data: buf, attrs: 0x20 });
          console.log(`[upload] wrote ${fullPath} (${buf.length} bytes)`);
        }
        if (self.instance.exports.opendlg_refresh_listbox) {
          self.instance.exports.opendlg_refresh_listbox(dlgHwnd);
          if (self.renderer) self.renderer.invalidate(dlgHwnd);
        }
        document.body.removeChild(input);
      };
      document.body.appendChild(input);
      input.click();
    };
    h.file_download = (pathWa) => {
      const path = self.readString(pathWa);
      if (!path) return;
      const vfs = self._helpCtx && self._helpCtx.vfs;
      if (!vfs) return;
      const entry = vfs.files.get(path.toLowerCase());
      if (!entry) {
        console.log(`[download] no file at ${path}`);
        return;
      }
      const blob = new Blob([entry.data], { type: 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = path.replace(/^.*\\/, '');
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => {
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
      }, 1000);
      console.log(`[download] ${path} (${entry.data.length} bytes)`);
    };
    // The About dialog is built entirely in WAT by $create_about_dialog
    // (see src/09a-handlers.wat:$handle_ShellAboutA). This host import
    // only logs; matches lib/host-imports.js signature.
    h.shell_about = (dlgHwnd, ownerHwnd, appPtr) => {
      const appName = self.readString(appPtr);
      console.log(`[ShellAbout] dlg=0x${dlgHwnd.toString(16)} owner=0x${ownerHwnd.toString(16)} "${appName}"`);
      self.logToUI(`[ShellAbout] ${appName}`);
      return 1;
    };
    h.message_box = (hWnd, textPtr, captionPtr, uType) => {
      const text = self.readString(textPtr);
      const caption = self.readString(captionPtr);
      const assertish = /Debug Assertion Failed|Assertion failed|Microsoft Visual C\+\+ Debug/i.test(
        `${caption}\n${text}`,
      );
      // Comic Chat's debug build can re-hit the SAME assert (same file:line)
      // thousands of times per run (a stuck idle-update loop) — throttle
      // PER LOCATION so a runaway loop doesn't drown the log, but still show
      // the first few hits of every distinct assert site (not just whichever
      // fired first overall — a global counter missed later-onset loops).
      const fileLineM = /File:\s*(\S+)[\s\S]*?Line:\s*(\d+)/.exec(text);
      const assertKey = fileLineM ? `${fileLineM[1]}:${fileLineM[2]}` : text.slice(0, 40);
      if (!self._assertDumpCounts) self._assertDumpCounts = new Map();
      const seen = self._assertDumpCounts.get(assertKey) || 0;
      self._assertDumpCounts.set(assertKey, seen + 1);
      const showFull = !assertish || seen < 3;
      if (showFull) {
        console.log(`[MessageBox] "${caption}": "${text}"`);
        self.logToUI(`[MessageBox] ${caption}: ${text}`);
      } else if (seen === 3) {
        console.log(`[MessageBox] "${caption}" at ${assertKey} — further hits suppressed`);
      }
      // Per-site dump throttling above hides the true VOLUME of a runaway
      // assert loop (a site firing 20000x logs the identical 4 lines as one
      // firing 20x) — surface the real totals periodically so a fix's actual
      // impact on loop size is measurable, not just "which sites got hit at
      // least once". Gated behind cb.wine.treeDebug like the rest of this
      // forensics block.
      if (assertish && globalThis._ccWineDbg) {
        self._assertishTotal = (self._assertishTotal || 0) + 1;
        if (self._assertishTotal % 500 === 0) {
          const tally = Object.fromEntries(self._assertDumpCounts);
          console.log('[wine-assert-tally]', self._assertishTotal, JSON.stringify(tally));
        }
      }
      // Comic Chat forensics: dump the ring of the last ~60 real API calls
      // that led up to this assert (see the h.log ring buffer above). The
      // assert text names a file:line (e.g. "winocc.cpp line 290") but not
      // which host import ran right before it — the ring answers that.
      if (assertish && showFull && self._apiRing && self._apiRing.length) {
        console.log('[wine-assert-ring]', assertKey, JSON.stringify(self._apiRing));
      }
      const buttons = (uType >>> 0) & 0xf;
      if (assertish || buttons === 2) return 5; // IDIGNORE
      return 1;
    };
    h.exit = (code) => {
      console.log('[ExitProcess] code:', code);
      if (!self._inDllInit) {
        self.logToUI('[ExitProcess] code: ' + code);
        self.logToUI('--- Program exited ---');
        self.running = false;
        if (self.renderer) {
          if (self._multiApp) {
            self._removeAppWindows();
          } else {
            self.renderer._exited = true;
            self.renderer.windows = {};
          }
          self.renderer.repaint();
        }
      }
    };
    h.create_window = (hwnd, style, x, y, cx, cy, titlePtr, menuId) => {
      const title = self.readString(titlePtr);
      if (self.verbose) console.log(`[CreateWindow] hwnd=0x${hwnd.toString(16)} title="${title}" menu=${menuId} pos=${x},${y} size=${cx}x${cy}`);
      self.logToUI(`[CreateWindow] "${title}"`);
      if (self.renderer) self.renderer.createWindow(hwnd, style, x, y, cx, cy, title, menuId, self.instance, self.memory);
      return hwnd;
    };
    h.dialog_loaded = (hwnd, parentHwnd) => {
      if (self.verbose) console.log(`[CreateDialog] hwnd=0x${hwnd.toString(16)} parent=0x${parentHwnd.toString(16)}`);
      if (self.renderer) self.renderer.createDialog(hwnd, parentHwnd, self.instance, self.memory);
      // Sync snapshot — setTimeout below runs after WM_INITDIALOG / yields.
      let dlgTitle = '';
      try {
        const ex0 = self.instance && self.instance.exports;
        dlgTitle = (self.renderer && self.renderer.windows
          && self.renderer.windows[hwnd >>> 0]
          && self.renderer.windows[hwnd >>> 0].title) || '';
        if (/^Connect$/i.test(dlgTitle)) self._comicLoginSeen = true;
        console.log('[wine] dialog_loaded SYNC hwnd', hwnd >>> 0,
          'title', JSON.stringify(dlgTitle),
          'pump', ex0 && ex0.get_dlg_pump_hwnd ? (ex0.get_dlg_pump_hwnd() >>> 0) : -1);
      } catch (_) { /* ignore */ }
      // Comic Chat Connect: DDX sometimes leaves IDC_PORTNUM empty/0 (DDV then
      // rejects OK). After WM_INITDIALOG, force "6667" on the port edit.
      setTimeout(() => {
        try {
          const win = self.renderer && self.renderer.windows
            ? self.renderer.windows[hwnd >>> 0] : null;
          if (!win || !/^Connect$/i.test(win.title || '')) return;
          const ex = self.instance && self.instance.exports;
          if (!ex || !ex.send_message || !ex.get_image_base) return;
          console.log('[wine] Connect: dialog_loaded +400 hwnd', hwnd >>> 0,
            'pump', ex.get_dlg_pump_hwnd ? (ex.get_dlg_pump_hwnd() >>> 0) : -1,
            'ended', ex.get_dlg_ended ? (ex.get_dlg_ended() | 0) : -1);
          // Controls live in WAT CONTROL_TABLE, not renderer.windows.
          const portHwnd = ex.ctrl_find_by_id
            ? (ex.ctrl_find_by_id(hwnd >>> 0, 1026) >>> 0) // IDC_PORTNUM
            : 0;
          if (!portHwnd) {
            console.log('[wine] Connect: IDC_PORTNUM not found on hwnd', hwnd >>> 0);
            return;
          }
          // Scratch below GUEST_BASE (0x12000); guest VA via inverse g2w.
          const scratchWa = 0x900;
          const imageBase = ex.get_image_base() >>> 0;
          const guestPtr = (imageBase - 0x12000 + scratchWa) >>> 0;
          const mem = new Uint8Array(self.memory.buffer);
          const s = '6667';
          for (let i = 0; i < s.length; i++) mem[scratchWa + i] = s.charCodeAt(i);
          mem[scratchWa + s.length] = 0;
          ex.send_message(portHwnd, 0x000C, 0, guestPtr); // WM_SETTEXT
          console.log('[wine] Connect: forced IDC_PORTNUM=6667 on', portHwnd);
          // Nickname combo (id 1037) is often empty under soft-hold — DDX/OnOK
          // then refuses Connect. Seed ComicGuest into EDIT + COMBOBOX fields.
          const setText = (ctrlHwnd, text) => {
            const wa = 0x980;
            const gp = (imageBase - 0x12000 + wa) >>> 0;
            for (let i = 0; i < text.length; i++) mem[wa + i] = text.charCodeAt(i);
            mem[wa + text.length] = 0;
            ex.send_message(ctrlHwnd, 0x000C, 0, gp); // WM_SETTEXT
          };
          for (const nameId of [1037, 1016, 1001, 1040]) {
            const ne = ex.ctrl_find_by_id
              ? (ex.ctrl_find_by_id(hwnd >>> 0, nameId) >>> 0) : 0;
            if (!ne) continue;
            const dWa = 0xA80;
            const dGuest = (imageBase - 0x12000 + dWa) >>> 0;
            for (let i = 0; i < 64; i++) mem[dWa + i] = 0;
            const n0 = ex.send_message(ne, 0x000D, 63, dGuest) | 0;
            if (n0 > 0) continue;
            const nickPtr = (imageBase - 0x12000 + 0x980) >>> 0;
            setText(ne, 'ComicGuest');
            const rSet = ex.send_message(ne, 0x000C, 0, nickPtr) | 0;
            const rAdd = ex.send_message(ne, 0x0143, 0, nickPtr) | 0; // CB_ADDSTRING
            const rIns = ex.send_message(ne, 0x014A, 0, nickPtr) | 0; // CB_INSERTSTRING
            const rSel = ex.send_message(ne, 0x014E, 0, 0) | 0; // CB_SETCURSEL 0
            for (let i = 0; i < 64; i++) mem[dWa + i] = 0;
            const n1 = ex.send_message(ne, 0x000D, 63, dGuest) | 0;
            let s1 = '';
            for (let i = 0; i < n1; i++) s1 += String.fromCharCode(mem[dWa + i]);
            console.log('[wine] Connect: seeded nickname id', nameId, 'hwnd', ne,
              'set', rSet, 'add', rAdd, 'ins', rIns, 'sel', rSel, 'get', n1, JSON.stringify(s1));
          }
          // Dump child edit/combo texts (prove DDX can read what we set).
          try {
            const dump = [];
            for (let id = 1; id < 1200; id++) {
              const ch = ex.ctrl_find_by_id
                ? (ex.ctrl_find_by_id(hwnd >>> 0, id) >>> 0) : 0;
              if (!ch) continue;
              const cls = ex.ctrl_get_class ? (ex.ctrl_get_class(ch) | 0) : 0;
              if (cls !== 2 && cls !== 5) continue; // EDIT / COMBOBOX
              const dWa = 0xA00;
              const dGuest = (imageBase - 0x12000 + dWa) >>> 0;
              for (let i = 0; i < 64; i++) mem[dWa + i] = 0;
              const n = ex.send_message(ch, 0x000D, 63, dGuest) | 0;
              let s = '';
              for (let i = 0; i < n; i++) s += String.fromCharCode(mem[dWa + i]);
              dump.push({ id, cls, n, s });
            }
            console.log('[wine] Connect: control texts', JSON.stringify(dump));
          } catch (eDump) {
            console.log('[wine] Connect: text dump err', eDump && eDump.message);
          }
          // Auto-OK: managed-chrome clicks often miss the guest button.
          // Nested SendMessage(WM_COMMAND/IDOK) into the dialog proc — with
          // EIP restore for ordinary mid-modal sends, this reaches OnOK /
          // EndDialog. Prefer lParam = OK button HWND (MFC BN_CLICKED).
          // Also post to the modal queue in case the nested path returns
          // without EndDialog (paint-starved pump can still drain it).
          setTimeout(() => {
            try {
              const okBtn = ex.ctrl_find_by_id
                ? (ex.ctrl_find_by_id(hwnd >>> 0, 1) >>> 0) : 0;
              const okId = (okBtn && ex.ctrl_get_id) ? (ex.ctrl_get_id(okBtn) | 0) : -1;
              console.log('[wine] Connect: OK btn', okBtn, 'id', okId);
              const titlesBefore = self.renderer
                ? Object.values(self.renderer.windows).map((w) => w && w.title).filter(Boolean)
                : [];
              // Connect is CreateDialog (modeless) — dlg_pump stays 0. Nested
              // SendMessage(IDOK) from JS blocked the worker (~14s) and tripped
              // the hang watchdog. Post WM_COMMAND and let ExitProcess-park
              // drain it on the normal guest tick (same as a posted button
              // notification). Do NOT sync-call the dlgproc from host.
              if (ex.post_message_q && okBtn) {
                const pr = ex.post_message_q(hwnd >>> 0, 0x0111, 1, okBtn) | 0;
                const eip = ex.get_eip ? (ex.get_eip() >>> 0) : -1;
                const park = ex.get_exit_park_thunk ? (ex.get_exit_park_thunk() >>> 0) : -1;
                console.log('[wine] Connect: posted WM_COMMAND IDOK btn', okBtn,
                  'ret', pr, 'eip', eip.toString(16), 'park', park.toString(16),
                  'atPark', eip === park);
              }
              console.log('[wine] Connect: titles', JSON.stringify(titlesBefore));
            } catch (e2) {
              console.log('[wine] Connect auto-OK err', e2 && e2.message);
            }
          }, 300);
        } catch (e) {
          console.log('[wine] Connect port patch err', e && e.message);
        }
      }, 400);

      // Comic Chat Chat Room List — wait for ListView items (IRC 322), select
      // #lobby, click Join so the comic room panes open on HostBot traffic.
      // Title often lands via SetWindowText AFTER dialog_loaded; retry / scan.
      const armChatRoomList = (attempt) => {
        try {
          if (self._comicRoomListArmed) return;
          let listHwnd = hwnd >>> 0;
          const win0 = self.renderer && self.renderer.windows
            ? self.renderer.windows[listHwnd] : null;
          let title = (win0 && win0.title) || dlgTitle || '';
          if (/^Connect$/i.test(title)) return;
          if (!/Chat Room List/i.test(title)) {
            const found = self.renderer && self.renderer.windows
              ? Object.values(self.renderer.windows).find(
                (w) => w && /Chat Room List/i.test(w.title || ''),
              )
              : null;
            if (found) {
              listHwnd = found.hwnd >>> 0;
              title = found.title || title;
            } else if (attempt < 60) {
              if (attempt === 0 || attempt % 10 === 0) {
                console.log('[wine] ChatRoomList: waiting for title', 'try', attempt,
                  'dlg', JSON.stringify(title), 'hwnd', listHwnd);
              }
              setTimeout(() => armChatRoomList(attempt + 1), 500);
              return;
            } else {
              return;
            }
          }
          self._comicRoomListArmed = true;
          // Rebind hwnd for the rest of this closure's helpers.
          hwnd = listHwnd;
          console.log('[wine] ChatRoomList: tick hwnd', hwnd >>> 0, 'title', JSON.stringify(title));
          const ex = self.instance && self.instance.exports;
          if (!ex || !ex.ctrl_find_by_id || !ex.send_message) return;
          const dump = [];
          for (let id = 1; id < 2000; id++) {
            const ch = ex.ctrl_find_by_id(hwnd >>> 0, id) >>> 0;
            if (!ch) continue;
            const cls = ex.ctrl_get_class ? (ex.ctrl_get_class(ch) | 0) : -1;
            const style = ex.ctrl_get_style ? (ex.ctrl_get_style(ch) >>> 0) : 0;
            dump.push({ id, cls, style, hwnd: ch });
          }
          console.log('[wine] ChatRoomList: controls', JSON.stringify(dump));
          const lv = ex.ctrl_find_by_id(hwnd >>> 0, 1045) >>> 0; // SysListView32
          const joinBtn = ex.ctrl_find_by_id(hwnd >>> 0, 1011) >>> 0;
          const imageBase = ex.get_image_base ? (ex.get_image_base() >>> 0) : 0;
          const mem = new Uint8Array(self.memory.buffer);
          const guestOf = (wa) => ((imageBase - 0x12000 + wa) >>> 0);
          if (lv) {
            const probe = ex.send_message(lv, 0x10FE, 0, 0) >>> 0;
            console.log('[wine] ChatRoomList: listview probe', probe.toString(16),
              'hwnd', lv, 'cls', ex.ctrl_get_class ? (ex.ctrl_get_class(lv) | 0) : -1);
          }
          // Do NOT seed edits 1042/1044 — those are filter fields
          // ("Containing user"); putting "#lobby" there hides IRC 322 rooms.
          let attempts = 0;
          const readItemText = (index) => {
            const itemWa = 0xB00;
            const textWa = 0xB80;
            for (let i = 0; i < 40; i++) mem[itemWa + i] = 0;
            for (let i = 0; i < 64; i++) mem[textWa + i] = 0;
            const tp = guestOf(textWa);
            mem[itemWa + 20] = tp & 0xff;
            mem[itemWa + 21] = (tp >>> 8) & 0xff;
            mem[itemWa + 22] = (tp >>> 16) & 0xff;
            mem[itemWa + 23] = (tp >>> 24) & 0xff;
            mem[itemWa + 24] = 63; // cchTextMax
            const n = ex.send_message(lv, 0x102D, index, guestOf(itemWa)) | 0; // GETITEMTEXTA
            let s = '';
            for (let i = 0; i < n && i < 63; i++) s += String.fromCharCode(mem[textWa + i]);
            return { n, s };
          };
          const tryJoin = () => {
            attempts += 1;
            try {
              let count = lv ? (ex.send_message(lv, 0x1004, 0, 0) | 0) : 0; // LVM_GETITEMCOUNT
              console.log('[wine] ChatRoomList: LVM_GETITEMCOUNT', count, 'try', attempts);
              // Buzz 322→InsertItem is racy under soft-hold; seed #lobby so
              // destroy+fill always runs (otherwise tryJoin gives up and SAY
              // fires with panesFilled false — blank PageView, no BitBlt).
              if (count <= 0 && lv && attempts >= 3) {
                const itemWa = 0xE00;
                const textWa = 0xE40;
                const label = '#lobby';
                for (let i = 0; i < 40; i++) mem[itemWa + i] = 0;
                for (let i = 0; i < 64; i++) mem[textWa + i] = 0;
                for (let i = 0; i < label.length; i++) mem[textWa + i] = label.charCodeAt(i);
                mem[itemWa] = 0x01; // LVIF_TEXT
                const tp = guestOf(textWa);
                mem[itemWa + 20] = tp & 0xff;
                mem[itemWa + 21] = (tp >>> 8) & 0xff;
                mem[itemWa + 22] = (tp >>> 16) & 0xff;
                mem[itemWa + 23] = (tp >>> 24) & 0xff;
                const ir = ex.send_message(lv, 0x1007, 0, guestOf(itemWa)) | 0; // INSERTITEMA
                count = ex.send_message(lv, 0x1004, 0, 0) | 0;
                console.log('[wine] ChatRoomList: seeded #lobby insert', ir, 'count', count);
              }
              if (count <= 0) {
                if (attempts < 12) {
                  setTimeout(tryJoin, 500);
                  return;
                }
                console.log('[wine] ChatRoomList: empty list — destroy+fill anyway');
              }
              let txt = readItemText(0);
              // Dump LVIF_PARAM from Comic Chat's insert (Join needs this object).
              const itemWa0 = 0xB00;
              for (let i = 0; i < 40; i++) mem[itemWa0 + i] = 0;
              mem[itemWa0] = 0x05; // LVIF_TEXT|LVIF_PARAM
              mem[itemWa0 + 4] = 0; // iItem
              const tWa = 0xB80;
              for (let i = 0; i < 64; i++) mem[tWa + i] = 0;
              const tp0 = guestOf(tWa);
              mem[itemWa0 + 20] = tp0 & 0xff;
              mem[itemWa0 + 21] = (tp0 >>> 8) & 0xff;
              mem[itemWa0 + 22] = (tp0 >>> 16) & 0xff;
              mem[itemWa0 + 23] = (tp0 >>> 24) & 0xff;
              mem[itemWa0 + 24] = 63;
              const gi = ex.send_message(lv, 0x1005, 0, guestOf(itemWa0)) | 0; // LVM_GETITEMA
              const lParam = (mem[itemWa0 + 32] | (mem[itemWa0 + 33] << 8)
                | (mem[itemWa0 + 34] << 16) | (mem[itemWa0 + 35] << 24)) >>> 0;
              console.log('[wine] ChatRoomList: item0', JSON.stringify(txt),
                'getItem', gi, 'lParam', lParam.toString(16));
              // Owner-data / callback rows: ask parent via GETITEM again after
              // ListView's LVN_GETDISPINFO path (triggered by GETITEM with
              // empty cache). Also fill display text as a last resort.
              if (!lParam || !txt.s) {
                for (let i = 0; i < 40; i++) mem[itemWa0 + i] = 0;
                mem[itemWa0] = 0x05; // TEXT|PARAM
                mem[itemWa0 + 4] = 0;
                for (let i = 0; i < 64; i++) mem[tWa + i] = 0;
                mem[itemWa0 + 20] = tp0 & 0xff;
                mem[itemWa0 + 21] = (tp0 >>> 8) & 0xff;
                mem[itemWa0 + 22] = (tp0 >>> 16) & 0xff;
                mem[itemWa0 + 23] = (tp0 >>> 24) & 0xff;
                mem[itemWa0 + 24] = 63;
                // Force dispinfo by clearing cached text then GETITEM
                ex.send_message(lv, 0x1005, 0, guestOf(itemWa0));
                const lParam2 = (mem[itemWa0 + 32] | (mem[itemWa0 + 33] << 8)
                  | (mem[itemWa0 + 34] << 16) | (mem[itemWa0 + 35] << 24)) >>> 0;
                txt = readItemText(0);
                console.log('[wine] ChatRoomList: after dispinfo',
                  JSON.stringify(txt), 'lParam', lParam2.toString(16));
                if (lParam2) lParam = lParam2;
              }
              if (!txt.s) {
                const setWa = 0xC00;
                const setTxt = 0xC40;
                const label = '#lobby';
                for (let i = 0; i < 40; i++) mem[setWa + i] = 0;
                for (let i = 0; i < label.length; i++) mem[setTxt + i] = label.charCodeAt(i);
                mem[setTxt + label.length] = 0;
                mem[setWa] = 0x01; // LVIF_TEXT
                mem[setWa + 4] = 0; // iItem
                const stp = guestOf(setTxt);
                mem[setWa + 20] = stp & 0xff;
                mem[setWa + 21] = (stp >>> 8) & 0xff;
                mem[setWa + 22] = (stp >>> 16) & 0xff;
                mem[setWa + 23] = (stp >>> 24) & 0xff;
                const sr = ex.send_message(lv, 0x1006, 0, guestOf(setWa)) | 0; // SETITEMA
                txt = readItemText(0);
                console.log('[wine] ChatRoomList: filled text', sr, JSON.stringify(txt));
              }
              // Select item 0
              const itemWa = 0xB00;
              for (let i = 0; i < 40; i++) mem[itemWa + i] = 0;
              mem[itemWa + 12] = 0x03; // LVIS_FOCUSED|SELECTED
              mem[itemWa + 16] = 0x03;
              const sel = ex.send_message(lv, 0x102B, 0, guestOf(itemWa)) | 0; // LVM_SETITEMSTATE
              const next = ex.send_message(lv, 0x100C, 0xFFFFFFFF, 0x0002) | 0; // GETNEXTITEM SELECTED
              console.log('[wine] ChatRoomList: select0', sel, 'nextSel', next);
              // Dump button labels so we know which id is Join.
              const btnLabels = [];
              for (const id of [1, 2, 1000, 1001, 1011, 1014, 1038, 1046]) {
                const bh = ex.ctrl_find_by_id(hwnd >>> 0, id) >>> 0;
                if (!bh) continue;
                const dWa = 0xD00;
                for (let i = 0; i < 64; i++) mem[dWa + i] = 0;
                const n = ex.send_message(bh, 0x000D, 63, guestOf(dWa)) | 0;
                let s = '';
                for (let i = 0; i < n; i++) s += String.fromCharCode(mem[dWa + i]);
                btnLabels.push({ id, hwnd: bh, s });
              }
              console.log('[wine] ChatRoomList: buttons', JSON.stringify(btnLabels));
              // Enter room via "&Go To" (id 1038) only. Prior sync WM_NOTIFY /
              // LBUTTONDBLCLK / empty-id-1011 storms hung or aborted chat.exe
              // under ExitProcess-park before panes could paint.
              const go = btnLabels.find((b) => b.id === 1038)
                || btnLabels.find((b) => /go\s*to|join|enter|open/i.test(b.s));
              // Soft-hold already FileNews the comic frame; guest-main injects
              // JOIN/353/SAY. Posting Go To → EndDialog → ID_FILE_NEW re-enters
              // CreateView under ExitProcess-park and starves worker timers for
              // minutes (afterGoTo never runs). Destroy the room-list dialog
              // and fill panes directly instead.
              // Press the real Go To. The old path destroyed the dialog and
              // hand-filled the panes instead, because EndDialog → ID_FILE_NEW
              // used to starve the worker for minutes — but that also meant
              // chat.exe never sent a real IRC JOIN, so the Buzz proxy fanned
              // channel traffic out to nobody ("delivered 0") and the comic
              // page could only ever show the title panel. With MFC's own
              // RecalcLayout working (status-bar SB_GETBORDERS fix) Go To
              // completes; afterGoTo below still force-destroys the dialog if
              // it hasn't closed after ~10 s.
              try {
                if (go && ex.post_message_q) {
                  const pr = ex.post_message_q(hwnd >>> 0, 0x0111, go.id, go.hwnd) | 0;
                  console.log('[wine] ChatRoomList: posted Go To id', go.id, 'ret', pr);
                } else {
                  console.log('[wine] ChatRoomList: no Go To button — destroy+fill');
                  if (ex.destroy_window) ex.destroy_window(hwnd >>> 0);
                  if (self.renderer && self.renderer.windows) {
                    delete self.renderer.windows[hwnd >>> 0];
                  }
                }
              } catch (eDes) {
                console.log('[wine] ChatRoomList: Go To err', eDes && eDes.message);
              }
              const afterGoTo = (waitN) => {
                try {
                  const still = self.renderer && self.renderer.windows
                    && self.renderer.windows[hwnd >>> 0]
                    && /Chat Room List/i.test(self.renderer.windows[hwnd >>> 0].title || '');
                  if (!still) {
                    console.log('[wine] ChatRoomList: dialog closed after Join', 'wait', waitN);
                    self._comicPanesFilled = false;
                    // Do NOT re-post ID_FILE_NEW — a second FileNew under
                    // ExitProcess-park tears the frame down (CreateView assert).
                    // Comic Chat CreateView leaves PageView/MemberList at 0×0
                    // (nested splitter RecalcLayout never sizes the views).
                    // Fill zero-size content from sized pane parents (parent-
                    // relative 0,0), sync CONTROL_GEOM, then WM_SIZE/paint.
                    try {
                      const wins = self.renderer
                        ? Object.values(self.renderer.windows) : [];
                      const byHwnd = {};
                      for (const w of wins) {
                        if (w && w.hwnd) byHwnd[w.hwnd >>> 0] = w;
                      }
                      const watParent = (hw) =>
                        (ex.wnd_get_parent ? ex.wnd_get_parent(hw) : 0) >>> 0;
                      const needsSize = (w) =>
                        !w || !(w.w > 0) || !(w.h > 0);
                      const sizeChildInto = (w, pHwnd, nw, nh) => {
                        const p = byHwnd[pHwnd >>> 0];
                        if (!p || !(nw > 0) || !(nh > 0)) return false;
                        const cls = w.className || '';
                        console.log(
                          '[wine] ChatRoomList: fill child',
                          w.hwnd >>> 0, cls, `${w.w}x${w.h}`, '→', `${nw}x${nh}`,
                          'parent', pHwnd >>> 0,
                        );
                        // Child coords are parent-client relative.
                        w.x = 0;
                        w.y = 0;
                        w.w = nw | 0;
                        w.h = nh | 0;
                        w.parentHwnd = pHwnd >>> 0;
                        w.isChild = true;
                        // Only reparent when WAT parent differs — avoid churning
                        // MFC FromHandle maps on every fill.
                        const curParent = watParent(w.hwnd >>> 0);
                        if (ex.host_reparent_hwnd && curParent !== (pHwnd >>> 0)) {
                          ex.host_reparent_hwnd(w.hwnd >>> 0, pHwnd >>> 0);
                        }
                        if (ex.ctrl_set_geom) {
                          ex.ctrl_set_geom(w.hwnd >>> 0, 0, 0, nw | 0, nh | 0);
                        }
                        if (self.renderer && self.renderer._computeClientRect) {
                          self.renderer._computeClientRect(w);
                        }
                        return true;
                      };
                      let filled = 0;
                      // Set once the status-bar geometry fallback below finds
                      // it; paintPageViews (below) re-invalidates it on every
                      // periodic PageView repaint cycle, since the status bar
                      // and the main frame's own content share one back-
                      // canvas — a later full-client erase of the frame (no
                      // per-child clip exclusion in this renderer) silently
                      // paints white right back over the status bar's rect
                      // unless something redraws it again after.
                      let statusBarHwnd = 0;
                      const touched = new Set();
                      // The status bar's 20px never got carved OUT of the
                      // client area (see the StatusBar-geom comment below —
                      // MFC never RepositionBars-shrinks it), so the say row
                      // (the AfxWnd40sd host holding the EDIT + say-row
                      // ToolbarWindow32, both children at (0,0) inside it)
                      // keeps whatever height/width the app's OWN later
                      // WM_SIZE cascade gives it, sized to the ORIGINAL
                      // (un-shrunk) client rect — its absolute canvas bottom
                      // can land PAST the status bar's now-carved top edge.
                      // They then race on every repaint (whichever WM_PAINT
                      // drains last on a tick wins that shared strip of the
                      // one back-canvas — see the "no per-child clip
                      // exclusion" comment on statusBarHwnd above), which is
                      // why the status bar's sunken border/text render fine
                      // in isolation (confirmed via cb.wine.treeDebug's
                      // [wine-drawedge]/[wine-paintdc] logs) but come out
                      // flattened in a screenshot taken after the say row's
                      // own later repaint. Fix the geometry, not the race —
                      // push the say row UP so its bottom sits flush with
                      // (never past) the status bar's top, same fallback
                      // posture as the status-bar placement itself. Re-run
                      // from paintPageViews too (below): the app's real
                      // WM_SIZE cascade for the say row can land AFTER the
                      // one-shot call here, so a single check at fill-time
                      // can miss geometry that only settles later.
                      const fixSayRowOverlap = () => {
                        if (!ex.wnd_window_screen_y || !ex.wnd_client_screen_y) return;
                        const liveWins = self.renderer
                          ? Object.values(self.renderer.windows) : wins;
                        const mainWin = liveWins.find((mw) => mw && !mw.isChild
                          && /Comic Chat/i.test(mw.title || ''));
                        if (!mainWin) return;
                        const mainHwnd = mainWin.hwnd >>> 0;
                        const bar = liveWins.find((bw) => bw
                          && /msctls_statusbar32/i.test(bw.className || '')
                          && bw.w > 0 && bw.h > 0);
                        if (!bar) return;
                        const canvasInfo = self.renderer && self.renderer.getWindowCanvas
                          ? self.renderer.getWindowCanvas(mainHwnd) : null;
                        if (!canvasInfo || !canvasInfo.canvas) return;
                        const statusAbsY = (canvasInfo.canvas.height | 0) - (bar.h | 0);
                        const sayRowHost = liveWins.find((sw) => sw && sw.isChild
                          && sw.className === 'AfxWnd40sd'
                          && sw.w > 0 && sw.h > 0 && sw.h <= 40
                          && liveWins.some((cw) => cw && cw.isChild
                            && (cw.parentHwnd >>> 0) === (sw.hwnd >>> 0)
                            && /^EDIT$/i.test(cw.className || '')));
                        if (!sayRowHost) return;
                        const sayHwnd = sayRowHost.hwnd >>> 0;
                        const sayAbsY = (ex.wnd_window_screen_y(sayHwnd) | 0)
                          - (ex.wnd_window_screen_y(mainHwnd) | 0);
                        const sayAbsBottom = sayAbsY + (sayRowHost.h | 0);
                        const overlap = sayAbsBottom - statusAbsY;
                        if (overlap <= 0) return;
                        const gap = 1;
                        const newRelY = Math.max((sayRowHost.y | 0) - overlap - gap, 0);
                        if (newRelY === (sayRowHost.y | 0)) return;
                        sayRowHost.y = newRelY;
                        if (ex.ctrl_set_geom) {
                          ex.ctrl_set_geom(sayHwnd, sayRowHost.x | 0, newRelY,
                            sayRowHost.w | 0, sayRowHost.h | 0);
                        }
                        if (self.renderer && self.renderer._computeClientRect) {
                          self.renderer._computeClientRect(sayRowHost);
                        }
                        console.log(
                          '[wine] ChatRoomList: say-row shifted to avoid StatusBar overlap',
                          sayHwnd, `overlap=${overlap} newY=${newRelY}`,
                        );
                      };
                      // Content views that are tiny relative to their pane still
                      // need a fill (CreateWindow class-18 MemberList can land
                      // with a non-zero but useless size and skip needsSize).
                      const undersized = (w, p) => {
                        if (!p || !(p.w > 0) || !(p.h > 0)) return false;
                        const cls = w.className || '';
                        if (/SysListView|AfxFrameOrView/i.test(cls)) {
                          return (w.w | 0) < Math.floor(p.w * 0.8)
                            || (w.h | 0) < Math.floor(p.h * 0.8);
                        }
                        return false;
                      };
                      // Pass 1: children whose WAT/renderer parent is already sized.
                      for (const w of wins) {
                        if (!w || !w.isChild) continue;
                        const cls = w.className || '';
                        if (/tooltip/i.test(cls)) continue;
                        const pHwnd = watParent(w.hwnd >>> 0) || (w.parentHwnd >>> 0);
                        const p = byHwnd[pHwnd];
                        if (!needsSize(w) && w.w > 0 && !undersized(w, p)) continue;
                        if (!p || !(p.w > 0) || !(p.h > 0)) continue;
                        // Skip filling from the main frame — use pane parents.
                        if (!p.isChild && /Comic Chat/i.test(p.title || '')) continue;
                        const short = /EDIT|ToolbarWindow|msctls_statusbar/i.test(cls)
                          || (cls === 'AfxWnd40sd' && (w.h > 0 && w.h <= 40));
                        const nh = short ? Math.max(w.h || 40, 40) : p.h;
                        // The say-row toolbar (gesture buttons) is a NARROW strip
                        // on the left, NOT the full row — otherwise it covers the
                        // say EDIT that shares the row and the input box vanishes.
                        const nw = /ToolbarWindow/i.test(cls)
                          ? Math.min(p.w, 148)
                          : Math.max(p.w, short ? p.w : 1);
                        if (sizeChildInto(w, pHwnd, nw, nh)) {
                          filled++;
                          touched.add(w.hwnd >>> 0);
                          touched.add(pHwnd >>> 0);
                        }
                      }
                      // Pass 2: orphan PageView / MemberList / Say → vacant panes.
                      const panes = wins.filter((w) => w && w.isChild
                        && w.w > 0 && w.h > 0
                        && /AfxMDIFrame|AfxFrameOrView/i.test(w.className || ''))
                        .slice()
                        .sort((a, b) => (b.w * b.h) - (a.w * a.h));
                      const takePane = (pred) => {
                        const i = panes.findIndex(pred);
                        if (i < 0) return null;
                        return panes.splice(i, 1)[0];
                      };
                      for (const w of wins) {
                        if (!w || !w.isChild || !needsSize(w)) continue;
                        const cls = w.className || '';
                        let pane = null;
                        if (/SysListView/i.test(cls)) {
                          pane = takePane((p) => p.w > 0 && p.w <= 120 && p.h >= 80)
                            || takePane((p) => p.w > 0 && p.h >= 80);
                        } else if (/AfxFrameOrView/i.test(cls)) {
                          pane = takePane((p) => p.w >= 160 && p.h >= 80)
                            || takePane((p) => p.w > 0 && p.h > 0);
                        } else if (/^EDIT$/i.test(cls) || (cls === 'AfxWnd40sd' && (w.h > 0 && w.h <= 40))) {
                          pane = takePane((p) => /AfxFrameOrView/i.test(p.className || '') && p.w >= 200)
                            || (panes.length ? panes.shift() : null);
                        }
                        if (!pane) continue;
                        const short = /EDIT|AfxWnd40sd|ToolbarWindow/i.test(cls);
                        const nh = short ? Math.max(w.h || 40, 40) : pane.h;
                        // Same narrow say-row toolbar as pass 1 (keep the EDIT visible).
                        const nw2 = /ToolbarWindow/i.test(cls) ? Math.min(pane.w, 148) : pane.w;
                        if (sizeChildInto(w, pane.hwnd >>> 0, nw2, nh)) {
                          filled++;
                          touched.add(w.hwnd >>> 0);
                          touched.add(pane.hwnd >>> 0);
                        }
                      }
                      // Geometry only for sizing — do NOT host_resize_commit /
                      // post WM_SIZE (that re-enters RecalcLayout and hangs).
                      // MemberList: ensure WAT SysListView32 + seed nicks so the
                      // pane isn't blank white (guest InsertItem often never
                      // lands under ExitProcess-park; CreateWindowEx class 18
                      // handles new creates — adopt covers any miss).
                      const imageBase2 = ex.get_image_base
                        ? (ex.get_image_base() >>> 0) : 0;
                      const mem2 = new Uint8Array(self.memory.buffer);
                      const guestOf2 = (wa) => ((imageBase2 - 0x12000 + wa) >>> 0);
                      const insertLvText = (lvHwnd, text, iItem) => {
                        const itemWa = 0xE00;
                        const textWa = 0xE40;
                        for (let i = 0; i < 40; i++) mem2[itemWa + i] = 0;
                        for (let i = 0; i < 64; i++) mem2[textWa + i] = 0;
                        for (let i = 0; i < text.length && i < 63; i++) {
                          mem2[textWa + i] = text.charCodeAt(i);
                        }
                        mem2[itemWa] = 0x01; // LVIF_TEXT
                        mem2[itemWa + 4] = iItem & 0xff;
                        mem2[itemWa + 5] = (iItem >>> 8) & 0xff;
                        mem2[itemWa + 6] = (iItem >>> 16) & 0xff;
                        mem2[itemWa + 7] = (iItem >>> 24) & 0xff;
                        const tp = guestOf2(textWa);
                        mem2[itemWa + 20] = tp & 0xff;
                        mem2[itemWa + 21] = (tp >>> 8) & 0xff;
                        mem2[itemWa + 22] = (tp >>> 16) & 0xff;
                        mem2[itemWa + 23] = (tp >>> 24) & 0xff;
                        return ex.send_message(lvHwnd, 0x1007, 0, guestOf2(itemWa)) | 0;
                      };
                      // Size an out-of-place MemberList SysListView32 into its
                      // real ~100x112 sub-frame, not the whole right-side
                      // column. Takes a wins-like array so it can be re-run
                      // against LIVE geometry later (see fixMemberListGeom
                      // below) — the fill-time snapshot below can catch this
                      // window BEFORE its own real sub-frame (10005-shaped)
                      // has been distinguished from its MDI-frame ANCESTOR
                      // (the whole column): both briefly report the SAME
                      // outer geometry until the sub-frame's own WM_SIZE
                      // lands (see $handle_DeferWindowPos's comment — needed
                      // so Comic Chat's CBodyCam wheel/avatar pane gets a
                      // correctly-sized OnSize instead of caching a stale
                      // pre-layout width — but it means MORE windows now
                      // share the one WM_SIZE queue, so a snapshot taken too
                      // early can catch the ancestor and sub-frame tied at
                      // the same size). Smallest-AREA match prefers the tight
                      // sub-frame once it has distinguished itself; re-running
                      // this later against live data (paintPageViews) catches
                      // the case where, at fill-time, they're STILL tied.
                      const fixMemberListPane = (liveWins) => {
                        let didFix = false;
                        for (const w of liveWins) {
                          if (!w || !w.isChild) continue;
                          if (!/SysListView/i.test(w.className || '')) continue;
                          const hw = w.hwnd >>> 0;
                          // Last-chance size into the narrow member pane. The
                          // real Comic Chat member list is flush to the top of
                          // its pane (no header band) — an earlier 40px offset
                          // reserved room for a "header sibling" that doesn't
                          // exist in our window tree, so it only produced an
                          // empty gap above row 0. header = 0 fills the pane.
                          if ((w.w >= 40 && w.h >= 80 && w.h < 200) && w.y === 0) continue;
                          let pane = null;
                          for (const p of liveWins) {
                            if (!p || !p.isChild || !(p.w > 0) || !(p.w <= 120) || !(p.h >= 80)) continue;
                            if (!/AfxFrameOrView|AfxMDIFrame/i.test(p.className || '')) continue;
                            if (!pane || (p.w * p.h) < (pane.w * pane.h)) pane = p;
                          }
                          if (!pane) continue;
                          const header = 0;
                          const nh = Math.max(pane.h - header, 80);
                          if ((w.parentHwnd >>> 0) === (pane.hwnd >>> 0) && w.w === (pane.w | 0)
                              && w.h === (nh | 0) && w.y === header) continue; // already correct
                          w.x = 0;
                          w.y = header;
                          w.w = pane.w | 0;
                          w.h = nh | 0;
                          w.parentHwnd = pane.hwnd >>> 0;
                          w.isChild = true;
                          const curParent = watParent(hw);
                          if (ex.host_reparent_hwnd && curParent !== (pane.hwnd >>> 0)) {
                            ex.host_reparent_hwnd(hw, pane.hwnd >>> 0);
                          }
                          if (ex.ctrl_set_geom) {
                            ex.ctrl_set_geom(hw, 0, header, pane.w | 0, nh | 0);
                          }
                          if (self.renderer && self.renderer._computeClientRect) {
                            self.renderer._computeClientRect(w);
                          }
                          if (ex.host_invalidate_hwnd) ex.host_invalidate_hwnd(hw);
                          if (ex.post_message_q) ex.post_message_q(hw, 0x000F, 0, 0);
                          didFix = true;
                          console.log(
                            '[wine] ChatRoomList: MemberList geom',
                            hw, `0,${header} ${pane.w}x${nh}`,
                          );
                        }
                        return didFix;
                      };
                      if (fixMemberListPane(wins)) filled++;
                      for (const w of wins) {
                        if (!w || !w.isChild) continue;
                        if (!/SysListView/i.test(w.className || '')) continue;
                        const hw = w.hwnd >>> 0;
                        if (!(w.w > 0) || !(w.h > 0)) continue;
                        const clsNow = ex.ctrl_get_class
                          ? (ex.ctrl_get_class(hw) | 0) : 0;
                        if (clsNow !== 18 && ex.ctrl_adopt_listview) {
                          ex.ctrl_adopt_listview(hw, 0);
                          console.log(
                            '[wine] ChatRoomList: adopted MemberList',
                            hw, 'was class', clsNow,
                          );
                        }
                        let count = ex.send_message(hw, 0x1004, 0, 0) | 0;
                        if (count <= 0) {
                          const a = insertLvText(hw, 'ComicGuest', 0);
                          const b = insertLvText(hw, 'HostBot', 1);
                          count = ex.send_message(hw, 0x1004, 0, 0) | 0;
                          console.log(
                            '[wine] ChatRoomList: seeded MemberList',
                            hw, `${w.w}x${w.h}`, 'insert', a, b, 'count', count,
                          );
                        } else {
                          console.log(
                            '[wine] ChatRoomList: MemberList already has',
                            count, 'items', `${w.w}x${w.h}`,
                          );
                        }
                        touched.add(hw);
                      }
                      // Status bar: unlike the say-row EDIT/toolbar (sized
                      // correctly via real DeferWindowPos calls — see
                      // $wine-move logs), MFC's own CFrameWnd::RepositionBars
                      // never calls MoveWindow/DeferWindowPos on the real
                      // msctls_statusbar32 child of the main frame in this
                      // build, so it stays 0×0 forever and $statusbar_wndproc
                      // (09c3-controls.wat) has nothing to paint. Same
                      // geometry-only fallback as sizeChildInto above (no
                      // host_resize_commit / WM_SIZE — that re-enters
                      // RecalcLayout and hangs).
                      //
                      // Reparent onto the first-level client-filling child
                      // (e.g. 10002 below the titled top-level, geom
                      // "0,0 WxH" matching the frame's client rect) instead
                      // of the top-level itself: every OTHER control that
                      // paints correctly (MemberList/EDIT/Toolbar) descends
                      // from that same node.
                      //
                      // Placement is calibrated against the REAL back-canvas
                      // pixel height, not WAT's own CLIENT_RECT belief —
                      // WAT's non-client-height assumption for a menu'd
                      // top-level (baked in at CreateWindowEx time) doesn't
                      // match this renderer's actual canvas size, so a
                      // bottom-anchor computed from CLIENT_RECT alone lands a
                      // couple dozen px below the canvas's real bottom edge
                      // and silently clips away entirely (confirmed via the
                      // TEMP $send_trace diagnostics in $statusbar_wndproc's
                      // WM_PAINT: wnd_client_screen_y kept landing >2px past
                      // getWindowCanvas(...).canvas.height every run). Derive
                      // the target from wnd_window_screen_y/wnd_client_screen_y
                      // — the SAME functions host-imports.js's _isWindowDC
                      // path uses to place the paint — so this can't drift
                      // out of sync with however that path actually resolves
                      // coordinates.
                      for (const w of wins) {
                        if (!w || !w.isChild) continue;
                        if (!/msctls_statusbar32/i.test(w.className || '')) continue;
                        if (w.w > 0 && w.h > 0) continue; // already sized by something real
                        const mainWin = wins.find((mw) => mw && !mw.isChild
                          && /Comic Chat/i.test(mw.title || ''));
                        if (!mainWin) continue;
                        const mainHwnd = mainWin.hwnd >>> 0;
                        const clientChild = wins.find((cw) => cw && cw.isChild
                          && (watParent(cw.hwnd >>> 0) || (cw.parentHwnd >>> 0)) === mainHwnd
                          && cw.w > 0 && cw.h > 0);
                        if (!clientChild) continue;
                        if (!ex.wnd_window_screen_y || !ex.wnd_client_screen_y) continue;
                        const canvasInfo = self.renderer && self.renderer.getWindowCanvas
                          ? self.renderer.getWindowCanvas(mainHwnd) : null;
                        if (!canvasInfo || !canvasInfo.canvas) continue;
                        const pHwnd = clientChild.hwnd >>> 0;
                        const clientW = clientChild.w | 0;
                        const sbH = 20;
                        const topScreenY = ex.wnd_window_screen_y(mainHwnd) | 0;
                        const clientChildScreenY = ex.wnd_client_screen_y(pHwnd) | 0;
                        const canvasBottomAbs = topScreenY + (canvasInfo.canvas.height | 0);
                        const sbY = Math.max(
                          (canvasBottomAbs - sbH) - clientChildScreenY,
                          0,
                        );
                        const hw = w.hwnd >>> 0;
                        w.x = 0;
                        w.y = sbY;
                        w.w = clientW;
                        w.h = sbH;
                        w.parentHwnd = pHwnd;
                        w.isChild = true;
                        const curParent = watParent(hw);
                        if (ex.host_reparent_hwnd && curParent !== pHwnd) {
                          ex.host_reparent_hwnd(hw, pHwnd);
                        }
                        if (ex.ctrl_set_geom) {
                          ex.ctrl_set_geom(hw, 0, sbY, clientW, sbH);
                        }
                        if (self.renderer && self.renderer._computeClientRect) {
                          self.renderer._computeClientRect(w);
                        }
                        filled++;
                        statusBarHwnd = hw;
                        console.log(
                          '[wine] ChatRoomList: StatusBar geom',
                          hw, `0,${sbY} ${clientW}x${sbH}`,
                        );
                        // host_invalidate_hwnd (not post_message_q) is the
                        // mechanism that actually reaches native-control
                        // paint: it sets both PAINT_FLAGS and the dirty rect,
                        // which $paint_drain_native_control_paints picks up
                        // every CACA0029 park tick and dispatches straight to
                        // $statusbar_wndproc via control_wndproc_dispatch — a
                        // posted WM_PAINT instead goes through
                        // $wnd_send_message, which (before the class-19/20
                        // carve-out added alongside this fallback) landed in
                        // AfxWndProc's default paint (nothing drawn). Belt and
                        // suspenders: also post a real WM_PAINT — it now
                        // routes correctly too, since $wnd_send_message (the
                        // CACA0029 park drain's delivery path) gained the
                        // same class-19/20 carve-out as its class-18 sibling.
                        if (ex.host_invalidate_hwnd) {
                          ex.host_invalidate_hwnd(hw);
                        }
                        if (ex.post_message_q) {
                          ex.post_message_q(hw, 0x000F, 0, 0);
                        }
                        // Best-effort immediate pass — see fixSayRowOverlap's
                        // own comment (declared above this loop) for why
                        // this ALSO needs to re-run from paintPageViews.
                        fixSayRowOverlap();
                      }
                      // Prefer the sized left content view (not the outer MDI
                      // frame). Paint MemberList / Say / Toolbar now.
                      // Do NOT paint PageView yet — OnCreate left scroll totals
                      // at LPtoDP(1,1)=0×0; OnDraw → AddScrollOffset / bars
                      // IDIV0 until UpdateScroll runs after the first panel.
                      // Clear any pending PageView WM_PAINT from OnCreate.
                      const pageViews = wins.filter((w) => w && w.isChild
                        && /AfxFrameOrView/i.test(w.className || '')
                        && w.w >= 160 && w.w < 380 && w.h >= 80)
                        .sort((a, b) => (b.w * b.h) - (a.w * a.h));
                      for (const pv of pageViews) {
                        if (ex.host_validate_hwnd) {
                          ex.host_validate_hwnd(pv.hwnd >>> 0);
                        }
                      }
                      for (const hw of touched) {
                        const w = byHwnd[hw];
                        if (!w || !(w.w > 0) || !(w.h > 0)) continue;
                        const cls = w.className || '';
                        if (!/SysListView|^EDIT$|ToolbarWindow/i.test(cls)) continue;
                        if (ex.post_message_q) {
                          ex.post_message_q(hw, 0x000F, 0, 0);
                        }
                      }
                      // After HostBot PRIVMSG creates panels, UpdateScroll sets
                      // real page extents — then PageView OnDraw is safe.
                      // Re-paint several times: IRC JOIN + PRIVMSG often land
                      // after the first timer (HostBot traffic before JOIN is
                      // dropped by the channel).
                      const paintPageViews = (tag) => {
                        try {
                          // Prefer invalidate + post — CACA0029 park drain
                          // sync-dispatches WM_PAINT under the heartbeated
                          // run() slice. Direct send_message from setTimeout
                          // has no heartbeat and a 1M-step cap that aborts
                          // mid-OnDraw ("not responding").
                          // Re-select at call time — relayoutFrame's WM_SIZE
                          // resizes the panes after the fill-time snapshot.
                          const liveWins = self.renderer
                            ? Object.values(self.renderer.windows) : wins;
                          const livePageViews = liveWins.filter((w) => w && w.isChild
                            && /AfxFrameOrView/i.test(w.className || '')
                            && w.w >= 100 && w.h >= 80)
                            .sort((a, b) => (b.w * b.h) - (a.w * a.h));
                          for (const pv of livePageViews) {
                            const hw = pv.hwnd >>> 0;
                            if (ex.host_invalidate_hwnd) {
                              ex.host_invalidate_hwnd(hw);
                            } else if (ex.invalidate_hwnd) {
                              ex.invalidate_hwnd(hw);
                            }
                            if (ex.post_message_q) {
                              ex.post_message_q(hw, 0x000F, 0, 0);
                            }
                          }
                          // Re-check the say-row/status-bar overlap with LIVE
                          // geometry — the app's own WM_SIZE cascade for the
                          // say row can land well after the one-shot check
                          // at fill-time (confirmed: the fill-time snapshot
                          // saw it at 554x40, the app later shrinks it to its
                          // real 443x23 placement), so this is the check that
                          // actually catches the final overlap.
                          fixSayRowOverlap();
                          // Same re-check for the MemberList pane: the
                          // fill-time snapshot can catch the SysListView32's
                          // real sub-frame and its MDI-frame ancestor still
                          // tied at the same size (see fixMemberListPane's own
                          // comment) — by now they've settled, so this catches
                          // whatever the one-shot check missed.
                          fixMemberListPane(liveWins);
                          // Re-assert the status bar LAST: it shares the main
                          // frame's back-canvas with the PageView content just
                          // repainted above, and this renderer has no per-
                          // child clip exclusion, so redraw it again after so
                          // it's the last thing composited into that rect.
                          if (statusBarHwnd) {
                            if (ex.host_invalidate_hwnd) {
                              ex.host_invalidate_hwnd(statusBarHwnd);
                            }
                            if (ex.post_message_q) {
                              ex.post_message_q(statusBarHwnd, 0x000F, 0, 0);
                            }
                          }
                          if (self.renderer && self.renderer.flushRepaint) {
                            self.renderer.flushRepaint(true);
                          }
                          console.log(
                            '[wine] ChatRoomList: PageView paint after join',
                            tag,
                            livePageViews.map((p) => p.hwnd >>> 0),
                          );
                        } catch (eR) {
                          console.log('[wine] ChatRoomList: re-paint err', eR && eR.message);
                        }
                      };
                      // WAT class-2 EDIT swallows WM_CHAR CR (CSayCtrl::OnChar
                      // never runs). After LIST+4.5s inject sets puiSelf, SETTEXT
                      // the Say box and WM_COMMAND ID_ACTIONS_SAY on its parent
                      // (CSayWnd::OnActionsSay → cui.Say → ChatSendText).
                      const submitSay = (tag) => {
                        try {
                          const now = self.renderer && self.renderer.windows
                            ? Object.values(self.renderer.windows) : wins;
                          const ed = now.filter((w) => w && w.isChild
                            && /^EDIT$/i.test(w.className || '')
                            && w.w >= 80 && w.h >= 16 && w.h <= 80)
                            .sort((a, b) => (b.w * b.h) - (a.w * a.h))[0];
                          if (!ed) {
                            console.log('[wine] ChatRoomList: no Say EDIT', tag);
                            return;
                          }
                          const hw = ed.hwnd >>> 0;
                          const parent = (ed.parentHwnd >>> 0) || 0;
                          const text = 'hello from ComicGuest - chat lives!';
                          // Same scratch band as MemberList LVM_INSERTITEM (0xE00).
                          // Re-bind after every send_message — guest growth
                          // detaches prior Uint8Array views (DataView OOB).
                          const textWa = 0xE00;
                          const gotWa = 0xE50;
                          let memSay = new Uint8Array(self.memory.buffer);
                          for (let i = 0; i < 80; i++) memSay[textWa + i] = 0;
                          for (let i = 0; i < text.length && i < 79; i++) {
                            memSay[textWa + i] = text.charCodeAt(i);
                          }
                          const tg = guestOf2(textWa);
                          const setRet = ex.send_message(hw, 0x000C, 0, tg) | 0;
                          memSay = new Uint8Array(self.memory.buffer);
                          for (let i = 0; i < 80; i++) memSay[gotWa + i] = 0;
                          const gotLen = ex.send_message(hw, 0x000D, 79, guestOf2(gotWa)) | 0;
                          memSay = new Uint8Array(self.memory.buffer);
                          let got = '';
                          for (let i = 0; i < gotLen && i < 79; i++) {
                            const c = memSay[gotWa + i];
                            if (!c) break;
                            got += String.fromCharCode(c);
                          }
                          const ID_ACTIONS_SAY = 32783;
                          const parentRec = now.find((w) => w && (w.hwnd >>> 0) === parent);
                          // Only Say frame + main AfxFrameOrView — flooding
                          // post_message_q (tooltips etc.) fills the 64-slot
                          // queue and drops later FD_READ for cooked PRIVMSG.
                          const main = now.find((w) => w && !w.isChild
                            && /AfxFrameOrView/i.test(w.className || '')
                            && w.w >= 300);
                          const targets = [parent, main ? (main.hwnd >>> 0) : 0]
                            .filter(Boolean);
                          const cmdReTs = [];
                          for (const th of [...new Set(targets)]) {
                            // Sync send while parked so OnActionsSay runs now.
                            const tr = ex.send_message(th, 0x0111, ID_ACTIONS_SAY, 0) | 0;
                            cmdReTs.push(`cmd:${th}=${tr}`);
                          }
                          console.log(
                            '[wine] ChatRoomList: Say submit',
                            tag, hw, `${ed.w}x${ed.h}`,
                            'set', setRet, 'gettext', gotLen, JSON.stringify(got),
                            'parent', parent,
                            parentRec ? parentRec.className : '?',
                            'main', main ? (main.hwnd >>> 0) : 0,
                            cmdReTs.join(','),
                          );
                        } catch (eSay) {
                          console.log('[wine] ChatRoomList: Say submit err', eSay && eSay.message);
                        }
                      };
                      // After LIST+4.5s handshake +1.5s cooked inject (~6s).
                      // Guest may spend seconds finishing nested OnDraw via
                      // run()-before-repark — invalidate after that settles.
                      // Say-submit automation is off: with real RecalcLayout
                      // the Say EDIT is a live MFC control, and a host SETTEXT
                      // + ID_ACTIONS_SAY races CSayCtrl's own text state —
                      // Comic Chat answers "Please type some text before you
                      // press this button" and the modal box wedges the park
                      // drain. Chat text comes from IRC traffic instead.
                      void submitSay;
                      setTimeout(() => paintPageViews('t1'), 12000);
                      setTimeout(() => paintPageViews('t2'), 16000);
                      setTimeout(() => paintPageViews('t3'), 20000);
                      if (self.renderer && self.renderer.flushRepaint) {
                        self.renderer.flushRepaint(true);
                      }
                      console.log(
                        '[wine] ChatRoomList: resize+paint seeded after Go To; filled',
                        filled,
                        'touched',
                        touched.size,
                      );
                      self._comicPanesFilled = true;
                      try { globalThis.__comicPanesFilled = true; } catch (_) { /* */ }
                      console.log('[wine] ChatRoomList: panesFilled signal set');
                      // The blanket fill above unsticks 0×0 views so the first
                      // panel paint can run, but leaves every pane stacked
                      // full-size at (0,0). The guest's own RecalcLayout DOES
                      // run correctly now (the old "WM_SIZE re-enters
                      // RecalcLayout and hangs" note predates the soft-DE/SEH
                      // + IDIV0 fixes) — post a real WM_SIZE so MFC computes
                      // the true lobby layout (page view left, member column
                      // right, say bar bottom), then refit the content
                      // controls into their now-sized panes and repaint.
                      const relayoutFrame = () => {
                        try {
                          const all = self.renderer
                            ? Object.values(self.renderer.windows) : [];
                          const main = all.find((w) => w && !w.isChild
                            && /Comic Chat/i.test(w.title || ''));
                          if (!main || !ex.post_message_q) return;
                          const cw = Math.max(1, (main.w | 0) - 6);
                          const chh = Math.max(1, (main.h | 0) - 26);
                          ex.post_message_q(main.hwnd >>> 0, 0x0005, 0,
                            ((chh & 0xFFFF) << 16) | (cw & 0xFFFF));
                          console.log('[wine] ChatRoomList: posted WM_SIZE',
                            main.hwnd >>> 0, `${cw}x${chh}`);
                        } catch (eS) {
                          console.log('[wine] ChatRoomList: WM_SIZE err', eS && eS.message);
                        }
                      };
                      const refitContent = () => {
                        try {
                          const all = self.renderer
                            ? Object.values(self.renderer.windows) : [];
                          const byH = {};
                          for (const w of all) {
                            if (w && w.hwnd) byH[w.hwnd >>> 0] = w;
                          }
                          for (const w of all) {
                            if (!w || !w.isChild) continue;
                            const cls = w.className || '';
                            if (!/SysListView|^EDIT$|ToolbarWindow/i.test(cls)) continue;
                            const p = byH[(w.parentHwnd >>> 0)
                              || (ex.wnd_get_parent ? ex.wnd_get_parent(w.hwnd >>> 0) >>> 0 : 0)];
                            if (!p || !(p.w > 0) || !(p.h > 0)) continue;
                            // The say-row toolbar (gesture buttons) shares its
                            // parent row with the say EDIT — keep it a narrow
                            // left strip, NOT the full row, or it re-covers the
                            // input box (this refit used to blow it up to
                            // 443x40 on top of the EDIT).
                            const tw = /ToolbarWindow/i.test(cls)
                              ? Math.min(p.w | 0, 148) : (p.w | 0);
                            if ((w.w | 0) === tw && (w.h | 0) === (p.h | 0)
                              && (w.x | 0) === 0 && (w.y | 0) === 0) continue;
                            w.x = 0;
                            w.y = 0;
                            w.w = tw;
                            w.h = p.h | 0;
                            if (ex.ctrl_set_geom) {
                              ex.ctrl_set_geom(w.hwnd >>> 0, 0, 0, tw, p.h | 0);
                            }
                            if (self.renderer && self.renderer._computeClientRect) {
                              self.renderer._computeClientRect(w);
                            }
                            console.log('[wine] ChatRoomList: refit', w.hwnd >>> 0,
                              cls, '→', `${p.w}x${p.h}`, 'in', p.hwnd >>> 0);
                            if (ex.post_message_q) {
                              ex.post_message_q(w.hwnd >>> 0, 0x000F, 0, 0);
                            }
                          }
                        } catch (eF) {
                          console.log('[wine] ChatRoomList: refit err', eF && eF.message);
                        }
                      };
                      setTimeout(relayoutFrame, 5000);
                      setTimeout(refitContent, 7500);
                    } catch (ePaint) {
                      console.log('[wine] ChatRoomList: post-paint err', ePaint && ePaint.message);
                    }
                    return;
                  }
                  if (waitN < 20) {
                    for (const id of [1011, 1038, 1, 1001, 1014]) {
                      const btn = ex.ctrl_find_by_id(hwnd >>> 0, id) >>> 0;
                      if (!btn || !ex.post_message_q) continue;
                      ex.post_message_q(hwnd >>> 0, 0x0111, id, btn);
                      console.log('[wine] ChatRoomList: retry click id', id, 'wait', waitN);
                    }
                    // Do not sync-send LBUTTONDBLCLK — blocks worker timers.
                    if (waitN === 12 && ex.destroy_window) {
                      console.log('[wine] ChatRoomList: force destroy_window', hwnd >>> 0);
                      try { ex.destroy_window(hwnd >>> 0); } catch (_) { /* */ }
                      if (self.renderer && self.renderer.windows) {
                        delete self.renderer.windows[hwnd >>> 0];
                      }
                    }
                    setTimeout(() => afterGoTo(waitN + 1), 800);
                  } else {
                    console.log('[wine] ChatRoomList: still open after waits', waitN);
                  }
                } catch (e3) {
                  console.log('[wine] ChatRoomList join retry err', e3 && e3.message);
                }
              };
              // Give the guest a beat to run EndDialog → ID_FILE_NEW before
              // polling (afterGoTo force-destroys the dialog if it sticks).
              setTimeout(() => {
                try {
                  afterGoTo(0);
                } catch (eImm) {
                  console.log('[wine] ChatRoomList: afterGoTo err', eImm && eImm.message);
                }
              }, 800);
              // Backup if immediate path returned while dialog somehow remains.
              let afterGoToStarted = true;
              const afterGoToKick = setInterval(() => {
                const open = self.renderer && self.renderer.windows
                  && self.renderer.windows[hwnd >>> 0]
                  && /Chat Room List/i.test(self.renderer.windows[hwnd >>> 0].title || '');
                if (!open && self._comicPanesFilled) {
                  clearInterval(afterGoToKick);
                  return;
                }
                console.log('[wine] ChatRoomList: afterGoTo kick backup');
                afterGoTo(1);
              }, 2000);
            } catch (e2) {
              console.log('[wine] ChatRoomList join err', e2 && e2.message);
              if (attempts < 20) setTimeout(tryJoin, 500);
            }
          };
          // Start after LIST→322 has had time to populate (inject JOIN is ~1.2s).
          setTimeout(tryJoin, 1800);
        } catch (e) {
          console.log('[wine] ChatRoomList dump err', e && e.message);
          self._comicRoomListArmed = false;
        }
      };
      setTimeout(() => armChatRoomList(0), 500);
    };

    h.set_window_text = (hwnd, textPtr) => {
      const text = self.readString(textPtr);
      console.log(`[SetWindowText] hwnd=0x${hwnd.toString(16)} "${text}"`);
      if (self.renderer) self.renderer.setWindowText(hwnd, text);
    };
    h.set_menu = (hwnd, menuResId) => {
      console.log(`[SetMenu] hwnd=0x${hwnd.toString(16)} menuRes=${menuResId}`);
      if (self.renderer) self.renderer.setMenu(hwnd, menuResId);
    };

    // --- Input ---
    h.check_input = () => {
      if (!self.renderer) return 0;
      // In multi-app mode, only dequeue events for this app's hwnd range
      let evt;
      if (self._hwndBase && self._multiApp) {
        const lo = self._hwndBase;
        const hi = lo + 0x10000;
        const q = self.renderer.inputQueue;
        const idx = q.findIndex(e => !e.hwnd || (e.hwnd >= lo && e.hwnd < hi));
        if (idx < 0) return 0;
        evt = q.splice(idx, 1)[0];
      } else {
        evt = self.renderer.checkInput();
      }
      if (!evt) return 0;
      self._lastInputEvent = evt;
      if (evt.msg !== 0x200) {
        self.logToUI('[input] msg=0x' + evt.msg.toString(16) + ' wParam=0x' + evt.wParam.toString(16));
      }
      return (evt.wParam << 16) | (evt.msg & 0xFFFF);
    };
    h.check_input_lparam = () => {
      return self._lastInputEvent ? (self._lastInputEvent.lParam | 0) : 0;
    };
    h.check_input_hwnd = () => {
      return self._lastInputEvent ? (self._lastInputEvent.hwnd | 0) : 0;
    };

    // Wire thread/event imports to ThreadManager
    h.create_thread = (s, p, sz) => self.threadManager ? self.threadManager.createThread(s, p, sz) : 0;
    h.exit_thread = (c) => self.threadManager && self.threadManager.exitThread(c);
    h.create_event = (m, i) => self.threadManager ? self.threadManager.createEvent(m, i) : 0;
    h.set_event = (handle) => self.threadManager ? self.threadManager.setEvent(handle) : 1;
    h.reset_event = (handle) => self.threadManager ? self.threadManager.resetEvent(handle) : 1;
    h.wait_single = (handle, t) => self.threadManager ? self.threadManager.waitSingle(handle, t) : 0;
    h.wait_multiple = (n, ha, wa, t) => self.threadManager ? self.threadManager.waitMultiple(n, ha, wa, t) : 0;
    h.create_semaphore = (initial, max) => self.threadManager ? self.threadManager.createSemaphore(initial, max) : 0;
    h.release_semaphore = (handle, count, prev) => self.threadManager ? self.threadManager.releaseSemaphore(handle, count, prev) : 0;

    // Slow-host-call trace (cb.wine.treeDebug): any single import that blocks
    // the worker long enough to starve the shell's freeze watchdog.
    if (self._treeDumpArmed) {
      for (const k of Object.keys(h)) {
        const fn = h[k];
        if (typeof fn !== 'function') continue;
        h[k] = function (...args) {
          const t0 = Date.now();
          try {
            return fn.apply(this, args);
          } finally {
            const dt = Date.now() - t0;
            if (dt > 300) {
              const ph = globalThis._ccBltT;
              console.log('[wine-slowcall]', k, dt + 'ms',
                args.map((a) => (typeof a === 'number' ? a : typeof a)).join(','),
                k === 'gdi_bitblt' && Array.isArray(ph)
                  ? ph.map(([n, t], i) => `${n}+${t - ph[0][1]}`).join(' ')
                  : '');
            }
          }
        };
      }
    }

    // Memory is set later in init()
    h.memory = null;

    // Window-geometry trace (`cb.wine.treeDebug`): every guest MoveWindow /
    // SetWindowPos that lands on a renderer window, with before → after. The
    // MFC layout bugs here are "who took the client area", which the tree
    // dumps alone can't attribute.
    if (self._treeDumpArmed) {
      // Park-drain repaint trace: WAT emits 0xE2170F00 then the hwnd. Raw
      // logging would be half a million lines, so tally per hwnd and print a
      // rolling summary — the shape that matters is "which window keeps
      // re-dirtying itself".
      const origLogI32 = h.log_i32;
      let paintTally = null;
      let paintPending = false;
      let paintTotal = 0;
      // 0xE2170F01 + hwnd + msg — every $wnd_send_message (see $send_trace).
      let sendPending = 0;
      let sendHwnd = 0;
      let sendKind = 'send';
      let sendMsg = 0;
      let sendLastKey = '';
      let sendWParam = 0;
      let sendTally = new Map();
      let sendTotal = 0;
      h.log_i32 = (val) => {
        const v = val >>> 0;
        if (sendPending === -1) {
          sendPending = -2;
          sendWParam = v;
          return;
        }
        if (sendPending === -2) {
          sendPending = 0;
          const key = `${sendLastKey}/w${sendWParam.toString(16)}@eip${v.toString(16)}`;
          sendTally.set(key, (sendTally.get(key) || 0) + 1);
          sendTally.delete(sendLastKey);
          return;
        }
        if (sendPending === 2) {
          sendPending = 1;
          sendHwnd = v;
          return;
        }
        if (sendPending === 1) {
          sendPending = sendKind === 'send' ? -1 : 0;
          sendTotal++;
          sendMsg = v;
          const key = `${sendKind} ${sendHwnd.toString(16)}:${v.toString(16)}`;
          sendLastKey = key;
          sendTally.set(key, (sendTally.get(key) || 0) + 1);
          if (sendTotal % 2000 === 0) {
            console.log('[wine-sendloop]', sendTotal,
              JSON.stringify(Object.fromEntries(
                [...sendTally.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10))));
            sendTally = new Map();
          }
          return;
        }
        if (v === 0xE2170F01 || v === 0xE2170F02 || v === 0xE2170F03 || v === 0xE2170F04) {
          sendPending = 2;
          sendKind = v === 0xE2170F01 ? 'send'
            : v === 0xE2170F02 ? 'post'
            : v === 0xE2170F03 ? 'guestsend' : 'setfocus';
          return;
        }
        if (paintPending) {
          paintPending = false;
          paintTotal++;
          const key = (v >>> 0).toString(16);
          paintTally.set(key, (paintTally.get(key) || 0) + 1);
          if (paintTotal % 200 === 0) {
            console.log('[wine-paintloop]', paintTotal,
              JSON.stringify(Object.fromEntries(paintTally)));
            paintTally = new Map();
          }
          return;
        }
        if (v === 0xE2170F00) {
          paintPending = true;
          if (!paintTally) paintTally = new Map();
          return;
        }
        return origLogI32(val);
      };
      // API-name tally (the IAT dispatcher calls host.log with the name):
      // during a wedge this says which Win32 call the guest is spinning on.
      const origApiLog = h.log;
      let apiTally = new Map();
      let apiTotal = 0;
      h.log = function (ptr, len) {
        try {
          const name = self.readString(ptr);
          if (name && name.length > 1) {
            apiTotal++;
            apiTally.set(name, (apiTally.get(name) || 0) + 1);
            if (apiTotal % 2000 === 0) {
              console.log('[wine-apiloop]', apiTotal, JSON.stringify(
                [...apiTally.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8)));
              apiTally = new Map();
            }
          }
        } catch { /* */ }
        return origApiLog ? origApiLog.apply(this, arguments) : undefined;
      };
      const origErase = h.erase_background;
      h.erase_background = (hwnd, brush) => {
        const r = origErase(hwnd, brush);
        const win = self.renderer && self.renderer.windows[hwnd >>> 0];
        console.log('[wine-erase]', (hwnd >>> 0).toString(16),
          win ? (win.className || '') : '?',
          win ? `${win.w}x${win.h}` : '', 'brush', brush);
        return r;
      };
      const origMetrics = h.get_text_metrics;
      h.get_text_metrics = (hdc) => {
        const r = origMetrics(hdc) | 0;
        console.log('[wine-metrics] hdc', (hdc >>> 0).toString(16),
          'h', r & 0xFFFF, 'aveW', (r >>> 16) & 0xFFFF);
        return r;
      };
      const origClient = h.get_window_client_size;
      h.get_window_client_size = (hwnd) => {
        const r = origClient(hwnd) | 0;
        console.log('[wine-clientsize]', (hwnd >>> 0).toString(16),
          `${r & 0xFFFF}x${(r >>> 16) & 0xFFFF}`);
        return r;
      };
      const origMove = h.move_window;
      h.move_window = (hwnd, x, y, w, hh, flags) => {
        const win = self.renderer && self.renderer.windows[hwnd >>> 0];
        const before = win ? `${win.x | 0},${win.y | 0} ${win.w | 0}x${win.h | 0}` : '(none)';
        const r = origMove(hwnd, x, y, w, hh, flags);
        const after = win ? `${win.x | 0},${win.y | 0} ${win.w | 0}x${win.h | 0}` : '(none)';
        console.log('[wine-move]', (hwnd >>> 0).toString(16),
          win ? (win.className || '') : '?', before, '→', after,
          'req', `${x},${y} ${w}x${hh}`, 'flags', (flags >>> 0).toString(16));
        return r;
      };
    }

    return { host: h, gdi: base.gdi };
  }

  logToUI(msg) {
    console.log(msg);
    const el = document.getElementById('log');
    if (el) {
      el.textContent += msg + '\n';
      el.scrollTop = el.scrollHeight;
    }
  }

  _getVersionInfo() {
    const info = {};
    try {
      const mem = new Uint8Array(this.memory.buffer);
      const needle = 'VS_VERSION_INFO';
      const searchStart = 0x12000;
      const searchEnd = Math.min(searchStart + 0x200000, mem.length);
      let viBase = 0;
      for (let p = searchStart; p < searchEnd - needle.length * 2; p += 2) {
        let match = true;
        for (let j = 0; j < needle.length; j++) {
          if (mem[p + j * 2] !== needle.charCodeAt(j) || mem[p + j * 2 + 1] !== 0) { match = false; break; }
        }
        if (match) { viBase = p - 6; break; }
      }
      if (!viBase) return info;
      const dv = new DataView(this.memory.buffer);
      const viSize = dv.getUint16(viBase, true);
      const keys = ['CompanyName', 'FileDescription', 'FileVersion', 'LegalCopyright', 'ProductName', 'ProductVersion'];
      for (const key of keys) {
        for (let p = viBase; p < viBase + viSize - key.length * 2; p += 2) {
          let match = true;
          for (let j = 0; j < key.length; j++) {
            if (mem[p + j * 2] !== key.charCodeAt(j) || mem[p + j * 2 + 1] !== 0) { match = false; break; }
          }
          if (!match) continue;
          let vp = p + (key.length + 1) * 2;
          while (vp % 4 !== 0) vp++;
          let val = '';
          for (let j = vp; j < viBase + viSize - 1; j += 2) {
            const ch = mem[j] | (mem[j + 1] << 8);
            if (ch === 0) break;
            val += String.fromCharCode(ch);
          }
          if (val) info[key] = val;
          break;
        }
      }
    } catch (e) {
      console.warn('[ShellAbout] version info parse error:', e);
    }
    return info;
  }

  async ensureUiFontsReady() {
    if (typeof document === 'undefined' || !document.fonts || !document.fonts.load) return;
    const loads = [
      document.fonts.load('11px "W95FA"'),
      document.fonts.load('bold 11px "W95FA"'),
      document.fonts.load('12px "W95FA"'),
      document.fonts.load('16px "Fixedsys Excelsior"'),
    ];
    if (document.fonts.ready) loads.push(document.fonts.ready);
    try {
      await Promise.race([
        Promise.all(loads),
        new Promise(resolve => setTimeout(resolve, 3000)),
      ]);
    } catch (_) {}
  }

  async init(canvas) {
    const compileEl = typeof document !== 'undefined' && document.getElementById('compile-status');
    let showTimeout = null;
    const cacheWarm = !!WineAssembly._wasmModulePromise;
    if (compileEl && !cacheWarm) {
      showTimeout = setTimeout(() => {
        compileEl.style.display = 'block';
      }, 100);
    }
    await this.ensureUiFontsReady();
    const wasmModule = await WineAssembly.getWasmModule();
    if (showTimeout) clearTimeout(showTimeout);
    if (compileEl) compileEl.style.display = 'none';
    // Load api_table.json so resolve_ordinal can map ordinal imports (e.g.
    // COMCTL32#17 -> InitCommonControls) to real handler IDs. Without this
    // every ordinal call crashes as "<ord> unimplemented".
    if (!this.apiTable) {
      try {
        const r = await fetch(`src/api_table.json?v=${WineAssembly.SOURCE_VERSION}`);
        this.apiTable = await r.json();
      } catch (e) {
        console.warn('[host] failed to load api_table.json:', e);
        this.apiTable = [];
      }
    }
    const imports = this.getImports();

    // Create shared memory externally
    this.memory = new WebAssembly.Memory({ initial: 2048, maximum: 2048, shared: true });
    imports.host.memory = this.memory;

    this.instance = await WebAssembly.instantiate(wasmModule, imports);
    this._wasmModule = wasmModule;
    if (this.renderer) {
      this.renderer.wasm = this.instance;
      this.renderer.wasmMemory = this.memory;
    }

    // Create ThreadManager
    const self = this;
    const makeWorkerImports = (tid) => {
      const mainCtx = self.hostCtx || self._helpCtx || {};
      const wi = self.getImports({
        detached: true,
        exports: self.instance.exports,
        vfs: mainCtx.vfs,
        sharedGdi: mainCtx.sharedGdi,
      });
      wi.host.memory = self.memory;
      wi.host.log = () => {};
      wi.host.log_i32 = () => {};
      wi.host.exit = () => {};
      return wi;
    };
    this.threadManager = new ThreadManager(this._wasmModule, this.memory, this.instance, makeWorkerImports);

    if (canvas && !this.renderer) {
      this.renderer = new Win98Renderer(canvas);
    }
  }

  static getWasmModule() {
    if (!WineAssembly._wasmModulePromise) {
      WineAssembly._wasmModulePromise = (async () => {
        const tailCalls = WineAssembly.supportsWasmTailCalls();
        console.log(`[host] wasm tail calls ${tailCalls ? 'enabled' : 'not available; using compatibility dispatch'}`);
        const bytes = await compileWat(
          f => fetch(`src/${f}?v=${WineAssembly.SOURCE_VERSION}`).then(r => r.text()),
          { tailCalls, sourceVersion: WineAssembly.SOURCE_VERSION }
        );
        return WebAssembly.compile(bytes);
      })();
    }
    return WineAssembly._wasmModulePromise;
  }

  static supportsWasmTailCalls() {
    if (WineAssembly._supportsWasmTailCalls !== undefined) {
      return WineAssembly._supportsWasmTailCalls;
    }
    // Minimal module:
    // (module (type (func)) (func (type 0) (return_call 1)) (func (type 0)))
    const probe = new Uint8Array([
      0x00, 0x61, 0x73, 0x6D, 0x01, 0x00, 0x00, 0x00,
      0x01, 0x04, 0x01, 0x60, 0x00, 0x00,
      0x03, 0x03, 0x02, 0x00, 0x00,
      0x0A, 0x09, 0x02, 0x04, 0x00, 0x12, 0x01, 0x0B, 0x02, 0x00, 0x0B,
    ]);
    let ok = false;
    try {
      ok = typeof WebAssembly !== 'undefined' &&
        typeof WebAssembly.validate === 'function' &&
        WebAssembly.validate(probe);
    } catch (_) {
      ok = false;
    }
    WineAssembly._supportsWasmTailCalls = ok;
    return ok;
  }

  async loadExe(url) {
    if (!this.instance) await this.init();

    const resp = await fetch(url);
    const exeBytes = new Uint8Array(await resp.arrayBuffer());
    this._exeBytes = exeBytes;

    // Resource parsing lives in WAT ($find_resource, $dlg_load,
    // $menu_load, $string_load_a, $rsrc_find_data_wa). The JS side no
    // longer pre-parses anything from the EXE bytes.

    // Load EXE into staging buffer
    const staging = this.instance.exports.get_staging();
    const mem = new Uint8Array(this.memory.buffer);
    mem.set(exeBytes, staging);

    // Load PE
    const entry = this.instance.exports.load_pe(exeBytes.length);
    console.log('PE loaded. Entry: 0x' + (entry >>> 0).toString(16).padStart(8, '0'));

    // Initialize DirectX COM vtable thunks (must be after load_pe sets image_base).
    if (this.instance.exports.init_dx_com_thunks) {
      this.instance.exports.init_dx_com_thunks();
    }

    // Set EXE name from URL
    const exeName = url.replace(/^.*[\\\/]/, '');
    this._exeName = exeName;
    this._exeUrl = url;
    if (this._helpCtx && this._helpCtx.vfs && this._helpCtx.vfs.files) {
      const exeData = new Uint8Array(exeBytes);
      this._helpCtx.vfs.files.set('c:\\app.exe', { data: exeData, attrs: 0x20 });
      this._helpCtx.vfs.files.set('c:\\' + exeName.toLowerCase(), { data: exeData, attrs: 0x20 });
    }
    if (this.instance.exports.set_exe_name) {
      const enc = new TextEncoder();
      const nameBytes = enc.encode(exeName);
      const mem2 = new Uint8Array(this.memory.buffer);
      const tmpOff = staging; // reuse staging as scratch
      mem2.set(nameBytes, tmpOff);
      this.instance.exports.set_exe_name(tmpOff, nameBytes.length);
    }

    return entry;
  }

  async loadFiles(urls, options = {}) {
    const vfs = this._helpCtx && this._helpCtx.vfs;
    if (!vfs) return;
    const concurrency = Math.max(1, options.concurrency || 6);
    let loaded = 0, failed = 0, next = 0;
    const total = urls.length;
    const loadOne = async (item) => {
      // Accept plain string (flat → c:\basename) or {url, vfsPath} for nested layouts.
      const url = (typeof item === 'string') ? item : item.url;
      const explicit = (typeof item === 'object') ? item.vfsPath : null;
      try {
        const resp = await fetch(url);
        if (!resp.ok) {
          failed++;
          return;
        }
        const data = new Uint8Array(await resp.arrayBuffer());
        let vfsPath;
        if (explicit) {
          vfsPath = explicit.toLowerCase().replace(/\//g, '\\');
          if (!/^[a-z]:/.test(vfsPath)) vfsPath = 'c:\\' + vfsPath.replace(/^\\+/, '');
          // Also register every parent directory so GetFileAttributes(dir) returns FILE_ATTRIBUTE_DIRECTORY.
          let p = vfsPath;
          while (true) {
            const idx = p.lastIndexOf('\\');
            if (idx <= 2) break;
            p = p.slice(0, idx);
            vfs.dirs.add(p);
          }
        } else {
          vfsPath = 'c:\\' + url.replace(/^.*[\\\/]/, '').toLowerCase();
        }
        vfs.files.set(vfsPath, { data, attrs: 0x20 });
        loaded++;
      } catch (_) {
        failed++;
      } finally {
        if (options.onProgress) options.onProgress({ loaded, failed, total, url });
      }
    };

    const workers = Array.from({ length: Math.min(concurrency, total) }, async () => {
      while (next < total) {
        const item = urls[next++];
        await loadOne(item);
      }
    });
    await Promise.all(workers);
    if (failed && options.required) {
      throw new Error(`failed to load ${failed} of ${total} data files`);
    }
  }

  async loadDlls(dllPaths) {
    if (!this.instance) return;
    const _loadDlls = (typeof DllLoader !== 'undefined' && DllLoader.loadDlls) || (typeof loadDlls === 'function' && loadDlls);
    if (!_loadDlls) return;
    // dllPaths can be strings (URLs) or {name, bytes} objects
    const configs = [];
    for (const item of dllPaths) {
      if (typeof item === 'string') {
        const resp = await fetch(item);
        if (!resp.ok) { console.error('Failed to fetch DLL:', item); continue; }
        const bytes = new Uint8Array(await resp.arrayBuffer());
        const name = item.split('/').pop();
        configs.push({ name, bytes });
      } else {
        configs.push(item);
      }
    }
    const exeBytes = this._exeBytes;
    this._inDllInit = true;
    const opts = {};
    if (this._exeName) opts.exeName = this._exeName;
    if (this._extraArgs) opts.extraArgs = this._extraArgs;
    opts.registerDllResources = (dllConfigs, dllResults) => {
      for (let i = 0; i < dllConfigs.length && i < dllResults.length; i++) {
        this._registerDllBitmapResources(dllConfigs[i].name, dllConfigs[i].bytes, dllResults[i].loadAddr);
      }
    };
    const results = _loadDlls(this.instance.exports, this.memory.buffer, exeBytes, configs, console.log, opts);
    this._inDllInit = false;
    this.running = true;
  }

  async handleComDllLoad() {
    const exports = this.instance.exports;
    // Read pending DLL name from COM yield state
    const dllNameWA = exports.get_com_dll_name ? exports.get_com_dll_name() : 0;
    if (!dllNameWA) {
      console.error('COM yield but no pending DLL name');
      exports.clear_yield();
      return;
    }
    const mem = new Uint8Array(this.memory.buffer);
    let dllName = '';
    for (let i = 0; i < 260; i++) {
      const ch = mem[dllNameWA + i];
      if (!ch) break;
      dllName += String.fromCharCode(ch);
    }
    // Extract just the filename
    const fileName = dllName.split('\\').pop().toLowerCase();
    console.log(`[COM] Loading DLL: ${fileName}`);

    try {
      // Try to fetch the DLL
      const paths = [`binaries/dlls/${fileName}`, `binaries/plugins/${fileName}`, `dlls/${fileName}`];
      let dllBytes = null;
      for (const p of paths) {
        try {
          const resp = await fetch(p);
          if (resp.ok) {
            dllBytes = new Uint8Array(await resp.arrayBuffer());
            console.log(`[COM] Fetched ${p} (${dllBytes.length} bytes)`);
            break;
          }
        } catch (_) {}
      }
      // Fallback: check VFS for the DLL bytes
      if (!dllBytes && this._helpCtx && this._helpCtx.vfs) {
        const vfs = this._helpCtx.vfs;
        for (const vp of [dllName.toLowerCase(), 'c:\\' + fileName, 'c:\\plugins\\' + fileName]) {
          const entry = vfs.files.get(vp);
          if (entry && entry.data) {
            dllBytes = entry.data;
            console.log(`[COM] Found ${fileName} in VFS (${dllBytes.length} bytes)`);
            break;
          }
        }
      }
      if (!dllBytes) {
        console.error(`[COM] Failed to fetch DLL: ${fileName}`);
        // Clear yield and let CoCreateInstance fail with REGDB_E_CLASSNOTREG
        exports.clear_yield();
        // Set EAX to error, advance ESP past the 5 stdcall args
        exports.set_eax(0x80040154);
        exports.set_esp(exports.get_esp() + 24);
        return;
      }

      // Load the DLL using existing infrastructure
      const _loadDll = (typeof DllLoader !== 'undefined' && DllLoader.loadDll) || null;
      if (_loadDll) {
        const result = _loadDll(exports, this.memory.buffer, dllBytes);
        console.log(`[COM] DLL loaded at 0x${result.loadAddr.toString(16)}`);
        // Patch EXE imports if we have EXE bytes
        if (this._exeBytes) {
          const _patchExeImports = (typeof DllLoader !== 'undefined' && DllLoader.patchExeImports) || null;
          if (_patchExeImports) {
            _patchExeImports(exports, this.memory.buffer, this._exeBytes, console.log);
          }
        }
        // Call DllMain if entry point exists
        if (result.dllMain) {
          const _callDllMain = (typeof DllLoader !== 'undefined' && DllLoader.callDllMain) || null;
          if (_callDllMain) {
            _callDllMain(exports, result.loadAddr, result.dllMain, console.log);
          }
        }
      }

      // Clear yield — run() will re-enter CoCreateInstance handler
      // which will retry and find the DLL now loaded
      exports.clear_yield();
      // Don't advance ESP — the handler will be re-invoked by the dispatch
    } catch (e) {
      console.error('[COM] DLL load error:', e);
      exports.clear_yield();
      exports.set_eax(0x80004005); // E_FAIL
      exports.set_esp(exports.get_esp() + 24);
    }
  }

  async handleHelpLoad() {
    const ctx = this._helpCtx;
    const baseName = (ctx._helpPendingPath || '').replace(/^.*[\\\/]/, '');
    if (!baseName) {
      this.instance.exports.clear_yield();
      return;
    }
    const paths = ['binaries/help/' + baseName, 'binaries/' + baseName];
    let data = null;
    for (const url of paths) {
      try {
        const resp = await fetch(url);
        if (resp.ok) {
          data = new Uint8Array(await resp.arrayBuffer());
          break;
        }
      } catch (_) {}
    }
    if (data && typeof HlpParser !== 'undefined') {
      try {
        const parser = new HlpParser(data);
        if (parser.parse()) {
          ctx._helpParser = parser;
          console.log(`[HelpLoad] Parsed ${baseName}: ${parser.topics.length} topics`);
        }
      } catch (e) {
        console.error('[HelpLoad] Parse error:', e);
      }
    }
    ctx._helpPendingPath = null;
    this.instance.exports.clear_yield();
  }

  _registerDllBitmapResources(name, bytes, loadAddr) {
    const _extractBitmapBytes = (typeof extractBitmapBytes === 'function')
      ? extractBitmapBytes
      : (typeof dibLib !== 'undefined' && dibLib.extractBitmapBytes);
    if (!_extractBitmapBytes) return;
    try {
      const bitmapBytes = _extractBitmapBytes(bytes);
      const count = Object.keys(bitmapBytes).length;
      if (count > 0) {
        this.dllResources = this.dllResources || {};
        this.dllResources[loadAddr] = { bitmapBytes };
        console.log(`DLL resources: ${name} has ${count} bitmaps`);
      }
    } catch (_) {}
  }

  async handleLoadLibrary() {
    const exports = this.instance.exports;
    const nameWA = exports.get_loadlib_name ? exports.get_loadlib_name() : 0;
    if (!nameWA) {
      exports.set_eax && exports.set_eax(0);
      exports.clear_yield && exports.clear_yield();
      return;
    }
    const mem = new Uint8Array(this.memory.buffer);
    let dllName = '';
    for (let i = 0; i < 260 && mem[nameWA + i]; i++) {
      dllName += String.fromCharCode(mem[nameWA + i]);
    }
    const fileName = dllName.split('\\').pop().toLowerCase();
    // RichEdit: the real riched20.dll pulls dozens of unimplemented GDI APIs
    // (GetOutlineTextMetricsA, …). CreateWindowEx already treats "RichEdit*"
    // as the WAT edit-class shim — return a fake HMODULE so MFC's
    // AfxInitRichEdit succeeds without loading the PE.
    if (fileName === 'riched20.dll' || fileName === 'riched32.dll') {
      console.log(`[LoadLibrary] ${fileName} → RichEdit class shim (no PE)`);
      exports.set_eax && exports.set_eax(0x7a000000);
      exports.clear_yield && exports.clear_yield();
      return;
    }
    const ctx = this._helpCtx;
    let dllBytes = ctx && ctx.readFile ? ctx.readFile(dllName) : null;

    if (!dllBytes) {
      const paths = [`binaries/dlls/${fileName}`, `binaries/plugins/${fileName}`, `dlls/${fileName}`];
      for (const p of paths) {
        try {
          const resp = await fetch(p);
          if (resp.ok) {
            dllBytes = new Uint8Array(await resp.arrayBuffer());
            break;
          }
        } catch (_) {}
      }
    }

    if (!dllBytes) {
      console.error(`[LoadLibrary] DLL not found: ${fileName}`);
      exports.set_eax && exports.set_eax(0);
      exports.clear_yield && exports.clear_yield();
      return;
    }

    const _loadDll = (typeof DllLoader !== 'undefined' && DllLoader.loadDll) || null;
    const _patchDllImports = (typeof DllLoader !== 'undefined' && DllLoader.patchDllImports) || null;
    const _callDllMain = (typeof DllLoader !== 'undefined' && DllLoader.callDllMain) || null;
    if (!_loadDll) {
      exports.set_eax && exports.set_eax(0);
      exports.clear_yield && exports.clear_yield();
      return;
    }

    try {
      const result = _loadDll(exports, this.memory.buffer, dllBytes);
      console.log(`[LoadLibrary] ${fileName} loaded at 0x${result.loadAddr.toString(16)}`);
      this._registerDllBitmapResources(fileName, dllBytes, result.loadAddr);
      if (_patchDllImports) {
        _patchDllImports(exports, this.memory.buffer, [{ name: fileName, bytes: dllBytes }], [result], console.log);
      }
      if (result.dllMain && _callDllMain) {
        _callDllMain(exports, result.loadAddr, result.dllMain, console.log);
      }
      exports.set_eax && exports.set_eax(result.loadAddr);
    } catch (e) {
      console.error('[LoadLibrary] load error:', e);
      exports.set_eax && exports.set_eax(0);
    }
    exports.clear_yield && exports.clear_yield();
  }

  _removeAppWindows() {
    if (!this.renderer || !this._hwndBase) return;
    const lo = this._hwndBase;
    const hi = lo + 0x10000;
    for (const hwnd of Object.keys(this.renderer.windows)) {
      const h = Number(hwnd);
      if (h >= lo && h < hi) {
        delete this.renderer.windows[hwnd];
      }
    }
  }

  run(stepsPerSlice = 100000) {
    this.stepsPerSlice = stepsPerSlice;
    this.running = true;
    const self = this;
    const step = async () => {
      if (!self.running) return;
      const beat = () => {
        if (typeof self.onSliceHeartbeat === 'function') self.onSliceHeartbeat();
      };
      try {
        beat();
        const activeStepsPerSlice = Math.max(1000, (self.stepsPerSlice | 0) || stepsPerSlice);
        // Check if main thread is waiting
        if (self.threadManager && self.threadManager.checkMainYield()) {
          // Main still waiting — just run worker threads
        } else {
          if (self.renderer) {
            self.renderer.wasm = self.instance;
            self.renderer.wasmMemory = self.memory;
          }
          const runStart = self.renderer && self.renderer._profileNow ? self.renderer._profileNow() : 0;
          // pc-local (z-run-slice-budget.patch): wall-clock budget the interpreter
          // so a heavy WM_PAINT (PuTTY terminal under software GL) can't pin the
          // worker past the shell's freeze watchdog. Small chunks + ≤100ms then
          // setTimeout back to the event loop (heartbeats / input).
          const budgetMs = 100;
          const chunkSteps = 500;
          let stepsLeft = activeStepsPerSlice;
          const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
          while (self.running && stepsLeft > 0) {
            const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
            if (now - t0 >= budgetMs) break;
            const n = Math.min(chunkSteps, stepsLeft);
            self.instance.exports.run(n);
            stepsLeft -= n;
            beat();
            if (!self.instance.exports.get_eip()) break;
            const yr = self.instance.exports.get_yield_reason
              ? (self.instance.exports.get_yield_reason() >>> 0) : 0;
            if (yr === 3 || yr === 4 || yr === 5) break;
          }
          if (runStart && self.renderer && self.renderer._profileMark) {
            self.renderer._profileMark('wasm-run-slice', {
              steps: activeStepsPerSlice - stepsLeft,
              ms: self.renderer._profileNow() - runStart,
            });
          }
          self._dxPresentTick = ((self._dxPresentTick || 0) + 1) & 15;
          if (self._dxPresentTick === 0 && self.hostCtx && self.hostCtx.sharedGdi && self.hostCtx.sharedGdi.presentBestDxOffscreen) {
            self.hostCtx.sharedGdi.presentBestDxOffscreen();
          }
          beat();
          if (self.renderer && self.renderer.flushRepaint) {
            self.renderer.flushRepaint(true);
          }
          beat();
          self._runSliceCount = (self._runSliceCount || 0) + 1;
          self._runHeartbeat = ((self._runHeartbeat || 0) + 1) & 31;
          if (self.instance && self.instance.exports) {
            const ex = self.instance.exports;
            const windows = self.renderer && self.renderer.windows ? Object.keys(self.renderer.windows).length : 0;
            const shouldLog = windows === 0
              ? (self._runSliceCount <= 64 || (self._runSliceCount & 7) === 0)
              : (self._runSliceCount <= 8 || self._runHeartbeat === 0);
            if (shouldLog) {
              const hex32 = v => (v >>> 0).toString(16).padStart(8, '0');
              const eip = ex.get_eip ? ex.get_eip() >>> 0 : 0;
              const ecx = ex.get_ecx ? ex.get_ecx() >>> 0 : 0;
              const esi = ex.get_esi ? ex.get_esi() >>> 0 : 0;
              const yr = ex.get_yield_reason ? ex.get_yield_reason() >>> 0 : 0;
              self.logToUI(`[run] slice=${self._runSliceCount} eip=0x${hex32(eip)} ecx=0x${hex32(ecx)} esi=0x${hex32(esi)} yield=${yr} windows=${windows}`);
            }
          }
        }
        // Soft-hold side effects (resize seed + Comic Chat WM_LOGINDLG).
        // Two entry paths: (1) EIP==0 after WinMain return — park then seed;
        // (2) ExitProcess already parked on CACA0029 (0xE2170029) — seed in
        // place. Without (2), a healthy park never hits EIP==0 and Connect
        // never appears.
        const parkFn = self.instance.exports.get_exit_park_thunk;
        const park = parkFn ? (parkFn() >>> 0) : 0;
        const curEip = self.instance.exports.get_eip
          ? (self.instance.exports.get_eip() >>> 0) : 0;
        const softHoldArm = () => {
          if (self._softHoldLogged) return;
          const wins = self.renderer && self.renderer.windows
            ? Object.values(self.renderer.windows) : [];
          const hasVisibleTop = wins.some(
            (w) => w && w.visible && !w.isChild && w.w > 0 && w.h > 0);
          if (!hasVisibleTop) return;
          self._softHoldLogged = true;
          console.log('[wine] soft-hold armed — resize seed + login');
          try {
            const ex = self.instance.exports;
            if (ex.host_resize_commit) {
              for (const w of wins) {
                if (!w || !w.visible || !(w.w > 0) || !(w.h > 0)) continue;
                ex.host_resize_commit(
                  w.hwnd >>> 0, w.x | 0, w.y | 0, w.w | 0, w.h | 0);
              }
              console.log('[wine] soft-hold seeded resize for sized hwnds');
            }
            // Comic Chat: first login is PostMessage(WM_LOGINDLG) from
            // CPageView::OnActivateView. Soft-hold never activates the
            // view, so ChatInitialize never runs. After layout, post
            // WM_USER+1 (WM_LOGINDLG) to one AfxFrameOrView so Connect
            // can appear under the park drain / MFC DoModal handoff.
            const isComic = wins.some(
              (w) => w && /Comic Chat/i.test(w.title || ''));
            if (isComic && ex.post_message_q) {
              setTimeout(() => {
                try {
                  // The app logs itself in (CPageView::OnActivateView posts
                  // WM_LOGINDLG) as soon as the frame lays out for real. A
                  // second forced login re-runs ChatInitialize on an already
                  // connected session: Comic Chat then spins its own Connect
                  // dialog notifications forever (~18k WM_COMMAND/s) and the
                  // lobby never paints. Only force it if no Connect dialog
                  // has appeared.
                  if (self._comicLoginSeen) {
                    console.log('[wine] soft-hold: Connect already seen — skip WM_LOGINDLG');
                    return;
                  }
                  const later = self.renderer
                    ? Object.values(self.renderer.windows) : [];
                  // PageView/TextView handle WM_LOGINDLG; ChatView splitter
                  // is also AfxFrameOrView and ignores it. Post to ALL
                  // candidates — CreateDialogParamA purges leftover 0x401s
                  // when the first DoModal starts (MFC uses CreateDialog,
                  // not DialogBoxParamA).
                  let n = 0;
                  for (const w of later) {
                    if (!w || !w.isChild) continue;
                    if (!/AfxFrameOrView/i.test(w.className || '')) continue;
                    ex.post_message_q(w.hwnd >>> 0, 0x401, 0, 0);
                    n++;
                  }
                  console.log('[wine] soft-hold posted WM_LOGINDLG to', n, 'views');
                } catch (e) {
                  console.log('[wine] soft-hold login post err', e && e.message);
                }
              }, 2000);
            }
          } catch (e) {
            console.log('[wine] soft-hold resize seed err', e && e.message);
          }
        };
        if (park && curEip === park) {
          softHoldArm();
        }
        if (!curEip && !self.instance.exports.get_yield_reason()) {
          // Comic Chat (debug MFC): InitInstance returns FALSE after ShowWindow
          // when splitter CreateView fails — WinMain returns without ExitProcess,
          // so EIP hits 0. Park on the soft-exit thunk so the painted window stays.
          const wins = self.renderer && self.renderer.windows
            ? Object.values(self.renderer.windows) : [];
          const hasVisibleTop = wins.some(
            (w) => w && w.visible && !w.isChild && w.w > 0 && w.h > 0);
          if (hasVisibleTop && park && self.instance.exports.set_eip) {
            softHoldArm();
            self.instance.exports.set_eip(park);
            if (self.running) { setTimeout(step, 0); }
            return;
          }
          self.logToUI('--- Program exited ---');
          self.running = false;
          if (self.renderer && self._multiApp) {
            self._removeAppWindows();
            self.renderer.repaint();
          }
          return;
        }
        // Handle yield reasons
        const yieldReason = self.instance.exports.get_yield_reason();
        if (yieldReason === 3) {
          await self.handleComDllLoad();
          if (self.running) { setTimeout(step, 0); }
          return;
        }
        if (yieldReason === 4) {
          await self.handleHelpLoad();
          if (self.running) { setTimeout(step, 0); }
          return;
        }
        if (yieldReason === 5) {
          await self.handleLoadLibrary();
          if (self.running) { setTimeout(step, 0); }
          return;
        }
        // Spawn and run worker threads
        if (self.threadManager) {
          if (self.threadManager._pendingThreads.length) {
            await self.threadManager.spawnPending();
          }
          if (self.threadManager.hasActiveThreads()) {
            self.threadManager.runSlice(Math.min(activeStepsPerSlice, 10000));
            self._dxPresentTick = ((self._dxPresentTick || 0) + 1) & 15;
            if (self._dxPresentTick === 0 && self.hostCtx && self.hostCtx.sharedGdi && self.hostCtx.sharedGdi.presentBestDxOffscreen) {
              self.hostCtx.sharedGdi.presentBestDxOffscreen();
            }
            if (self.renderer && self.renderer.flushRepaint) {
              self.renderer.flushRepaint(true);
            }
          }
        }
      } catch (e) {
        let eip = 0, yr = 0;
        try { eip = self.instance.exports.get_eip(); } catch {}
        try { yr = self.instance.exports.get_yield_reason(); } catch {}
        const eipHex = '0x' + (eip >>> 0).toString(16).padStart(8, '0');
        const unimpl = self.hostCtx && self.hostCtx.lastUnimplemented;
        const tag = unimpl ? ` [unimplemented: ${unimpl}]` : '';
        console.error('WASM crash:', e, 'EIP=' + eipHex, 'yield=' + yr, tag);
        self.logToUI('ERROR: ' + e.message + ' @ EIP=' + eipHex + ' yield=' + yr + tag);
        self.running = false;
        return;
      }
      if (self.running) {
        setTimeout(step, 0);
      }
    };
    step();
  }
}
