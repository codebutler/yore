import { propertyAt } from "../../std/record.ts";
import { ghosttyKey } from "../vendors/ghostty-key.ts";
import type { TerminalKey } from "../renderer/terminal-surface-contract.ts";
export interface TerminalKeyModes {
  readonly applicationCursor: boolean;
  readonly applicationKeypad: boolean;
  readonly kittyFlags: number;
}
interface KeyExports {
  readonly memory: WebAssembly.Memory;
  ghostty_wasm_alloc(size: number): number;
  ghostty_wasm_free(pointer: number, size: number): void;
  ghostty_key_encoder_new(allocator: number, out: number): number;
  ghostty_key_encoder_free(encoder: number): void;
  ghostty_key_encoder_setopt(encoder: number, option: number, value: number): number;
  ghostty_key_event_new(allocator: number, out: number): number;
  ghostty_key_event_free(event: number): void;
  ghostty_key_event_set_action(event: number, action: number): void;
  ghostty_key_event_set_key(event: number, key: number): void;
  ghostty_key_event_set_mods(event: number, mods: number): void;
  ghostty_key_event_set_utf8(event: number, text: number, length: number): void;
  ghostty_key_encoder_encode(
    encoder: number,
    event: number,
    out: number,
    size: number,
    written: number,
  ): number;
}
let engine: Promise<WebAssembly.Instance> | undefined;
/** The native key C API is bounded (one key, at most 32 bytes). Loading only
 * the WASM avoids importing the browser terminal bundle into either painter.
 * VT parsing and all unbounded work still belong to the worker. */
export async function loadTerminalKeyEncoder() {
  engine ??= (async () => {
    const response = await fetch(
      new URL("../../../vendor/ghostty/ghostty-vt.wasm", import.meta.url),
    );
    if (!response.ok) throw new Error(`Terminal keyboard load failed: ${String(response.status)}`);
    return (await WebAssembly.instantiate(await response.arrayBuffer(), {})).instance;
  })();
  return new TerminalKeyEncoder(await engine);
}
export class TerminalKeyEncoder {
  readonly #api: KeyExports;
  readonly #encoder: number;
  readonly #scratch: number;
  readonly #options = new Map<number, number>();
  #disposed = false;
  constructor(engine: { readonly exports: WebAssembly.Exports }) {
    this.#api = engine.exports as unknown as KeyExports;
    const api = this.#api;
    this.#scratch = api.ghostty_wasm_alloc(40);
    if (api.ghostty_key_encoder_new(0, this.#scratch) !== 0) {
      api.ghostty_wasm_free(this.#scratch, 40);
      throw new Error("Terminal key encoder initialization failed");
    }
    this.#encoder = new DataView(api.memory.buffer).getUint32(this.#scratch, true);
    this.#option(3, 1);
  }
  #option(option: number, value: number) {
    if (this.#options.get(option) === value) return;
    new Uint8Array(this.#api.memory.buffer)[this.#scratch] = value;
    this.#api.ghostty_key_encoder_setopt(this.#encoder, option, this.#scratch);
    this.#options.set(option, value);
  }
  encode(k: TerminalKey, modes: TerminalKeyModes): Uint8Array {
    const code = propertyAt(ghosttyKey, k.code) ?? propertyAt(ghosttyKey, k.key);
    if (this.#disposed || k.composing || code === undefined) return new Uint8Array();
    this.#option(0, Number(modes.applicationCursor));
    this.#option(1, Number(modes.applicationKeypad));
    this.#option(5, modes.kittyFlags);
    const api = this.#api,
      p = this.#scratch;
    if (api.ghostty_key_event_new(0, p) !== 0) throw new Error("Terminal key allocation failed");
    const event = new DataView(api.memory.buffer).getUint32(p, true);
    try {
      api.ghostty_key_event_set_key(event, code);
      api.ghostty_key_event_set_action(event, k.kind === "up" ? 0 : k.repeat ? 2 : 1);
      api.ghostty_key_event_set_mods(
        event,
        (k.shift ? 1 : 0) | (k.ctrl ? 2 : 0) | (k.alt ? 4 : 0) | (k.meta ? 8 : 0),
      );
      // oxlint-disable-next-line typescript/no-misused-spread -- Ghostty key encoding counts Unicode scalars, not grapheme clusters.
      if ([...k.key].length === 1) {
        const value =
          k.alt &&
          (k.key.codePointAt(0) ?? 0) > 127 &&
          k.code.startsWith("Key") &&
          k.code.length === 4
            ? k.code[3].toLowerCase()
            : k.key;
        const bytes = new TextEncoder().encode(value);
        const str = api.ghostty_wasm_alloc(bytes.length);
        try {
          new Uint8Array(api.memory.buffer, str, bytes.length).set(bytes);
          api.ghostty_key_event_set_utf8(event, str, bytes.length);
        } finally {
          api.ghostty_wasm_free(str, bytes.length);
        }
      }
      if (api.ghostty_key_encoder_encode(this.#encoder, event, p, 32, p + 32) !== 0)
        throw new Error("Terminal key encoding failed");
      const length = new DataView(api.memory.buffer).getUint32(p + 32, true);
      return new Uint8Array(api.memory.buffer, p, length).slice();
    } finally {
      api.ghostty_key_event_free(event);
    }
  }
  dispose() {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#api.ghostty_key_encoder_free(this.#encoder);
    this.#api.ghostty_wasm_free(this.#scratch, 40);
  }
}
