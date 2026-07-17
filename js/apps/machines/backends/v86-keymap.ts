// v86-keymap.js — pure DOM-key → PS/2 scancode translation, ported verbatim
// from v86's internal KeyboardAdapter (vendor/v86/libv86.js). The off-thread
// v86 backend runs the emulator in a worker with v86's own keyboard adapter
// disabled (it binds DOM listeners we can't deliver into the worker), so the
// HOST captures KeyboardEvents, translates them here, and posts raw scancodes
// to the worker which forwards them to `emulator.keyboard_send_scancodes`.
//
// Keeping the translation host-side (rather than embedding the maps in the
// classic worker) makes it a pure, browser-free leaf module — unit-tested with
// bun. The maps + the make/break-code logic are copied from v86 so guest
// keyboard behaviour matches the on-main-thread backend exactly.

// KeyboardEvent.keyCode → scancode (legacy fallback when `.code` is empty).
// Index = keyCode; value 0 means "no mapping".
// prettier-ignore
export const KEYCODE_MAP = [0,0,0,0,0,0,0,0,14,15,0,0,0,28,0,0,42,29,56,0,58,0,0,0,0,0,0,1,0,0,0,0,57,57417,57425,57423,57415,57419,57416,57421,80,0,0,0,0,82,83,0,11,2,3,4,5,6,7,8,9,10,0,39,0,13,0,0,0,30,48,46,32,18,33,34,35,23,36,37,38,50,49,24,25,16,19,31,20,22,47,17,45,21,44,57435,57436,57437,0,0,82,79,80,81,75,76,77,71,72,73,0,0,0,0,0,0,59,60,61,62,63,64,65,66,67,68,87,88,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,69,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,12,0,0,0,0,0,0,0,0,0,0,0,0,39,13,51,12,52,53,41,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,26,43,27,40,0,57435,57400,0,0,0,0,0,0,0,0,0,0,0,0,0,0];

// KeyboardEvent.code → scancode (the modern, preferred path). Values >255 are
// extended (0xE0-prefixed) scancodes, encoded as (0xE0 << 8) | code; the emit
// logic below splits them into two bytes.
// prettier-ignore
export const CODE_MAP = {Escape:1,Digit1:2,Digit2:3,Digit3:4,Digit4:5,Digit5:6,Digit6:7,Digit7:8,Digit8:9,Digit9:10,Digit0:11,Minus:12,Equal:13,Backspace:14,Tab:15,KeyQ:16,KeyW:17,KeyE:18,KeyR:19,KeyT:20,KeyY:21,KeyU:22,KeyI:23,KeyO:24,KeyP:25,BracketLeft:26,BracketRight:27,Enter:28,ControlLeft:29,KeyA:30,KeyS:31,KeyD:32,KeyF:33,KeyG:34,KeyH:35,KeyJ:36,KeyK:37,KeyL:38,Semicolon:39,Quote:40,Backquote:41,ShiftLeft:42,Backslash:43,KeyZ:44,KeyX:45,KeyC:46,KeyV:47,KeyB:48,KeyN:49,KeyM:50,Comma:51,Period:52,Slash:53,IntlRo:53,ShiftRight:54,NumpadMultiply:55,AltLeft:56,Space:57,CapsLock:58,F1:59,F2:60,F3:61,F4:62,F5:63,F6:64,F7:65,F8:66,F9:67,F10:68,NumLock:69,ScrollLock:70,Numpad7:71,Numpad8:72,Numpad9:73,NumpadSubtract:74,Numpad4:75,Numpad5:76,Numpad6:77,NumpadAdd:78,Numpad1:79,Numpad2:80,Numpad3:81,Numpad0:82,NumpadDecimal:83,IntlBackslash:86,F11:87,F12:88,NumpadEnter:57372,ControlRight:57373,NumpadDivide:57397,AltRight:57400,Home:57415,ArrowUp:57416,PageUp:57417,ArrowLeft:57419,ArrowRight:57421,End:57423,ArrowDown:57424,PageDown:57425,Insert:57426,Delete:57427,MetaLeft:57435,OSLeft:57435,MetaRight:57436,OSRight:57436,ContextMenu:57437};

/**
 * Resolve a KeyboardEvent's `.code`/`.keyCode` to a v86 scancode (>0), or 0 if
 * the key has no mapping.
 * @param {string} code
 * @param {number} keyCode
 * @returns {number}
 */
export function scancodeFor(code: string, keyCode: number): number {
  const fromCode = code ? (CODE_MAP as Record<string, number>)[code] : undefined;
  if (fromCode !== undefined) return fromCode;
  return KEYCODE_MAP[keyCode] || 0;
}

/**
 * Stateful translator mirroring v86's KeyboardAdapter make/break-code logic:
 * - re-pressing a still-held key (not an OS auto-repeat) emits a release first,
 * - releasing a key that isn't held is ignored,
 * - a release sets bit 0x80 on the scancode (break code),
 * - extended scancodes (>255) are split into 0xE0 prefix + low byte.
 * Each call returns the ordered scancode bytes to feed the emulator.
 */
export function createKeyTranslator() {
  /** @type {Set<number>} keys currently held down (by scancode) */
  const pressed: Set<number> = new Set();

  /**
   * @param {number[]} out
   * @param {number} scancode
   * @param {boolean} down
   * @param {boolean} repeat
   */
  const emit = (out: number[], scancode: number, down: boolean, repeat: boolean) => {
    if (down) {
      if (pressed.has(scancode) && !repeat) emit(out, scancode, false, false);
    } else if (!pressed.has(scancode)) {
      return;
    }
    if (down) pressed.add(scancode);
    else pressed.delete(scancode);
    const code = down ? scancode : scancode | 128;
    if (code > 255) out.push(code >> 8, code & 255);
    else out.push(code);
  };

  return {
    /**
     * @param {string} codeName  KeyboardEvent.code
     * @param {number} keyCode   KeyboardEvent.keyCode
     * @param {boolean} down      true = keydown, false = keyup
     * @param {boolean} [repeat]  KeyboardEvent.repeat
     * @returns {number[]} scancode bytes (empty if unmapped / ignored)
     */
    translate(codeName: string, keyCode: number, down: boolean, repeat: boolean = false): number[] {
      const scancode = scancodeFor(codeName, keyCode);
      if (!scancode) return [];
      const out: number[] = [];
      emit(out, scancode, down, repeat);
      return out;
    },
    /**
     * Release every held key (e.g. on blur / focus loss) so no key sticks down
     * in the guest. Returns the break-code bytes for all currently-held keys.
     * @returns {number[]}
     */
    releaseAll(): number[] {
      const out: number[] = [];
      // Snapshot first: emit() mutates `pressed` as it releases each key.
      const held = Array.from(pressed);
      for (const scancode of held) emit(out, scancode, false, false);
      return out;
    },
  };
}
