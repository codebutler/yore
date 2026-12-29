// QEMU's control channel (QMP): commands and what happens, a JSON text a line.
// https://www.qemu.org/docs/master/interop/qmp-spec.html
import type { JsonValue } from "../../../../std/json-value.ts";

export type ControlFields = Readonly<Record<string, JsonValue>>;

const TIMEOUT_MS = 30_000;
const isFields = (value: unknown): value is ControlFields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function createControl(write: (bytes: Uint8Array, files?: readonly number[]) => void) {
  let last = 0;
  let line = "";
  const decoder = new TextDecoder();
  const waiting = new Map<
    JsonValue,
    { resolve(value: JsonValue): void; reject(error: Error): void }
  >();
  const listeners = new Set<(event: string, data: ControlFields) => void>();
  let greet = (): void => {};
  let refuse = (_why: Error): void => {};
  const greeting = new Promise<void>((resolve, reject) => {
    greet = resolve;
    refuse = reject;
  });
  // Heard by `open`, if by anybody.
  greeting.catch(() => {});
  let closed: Error | null = null;

  const heard = (message: ControlFields) => {
    if ("QMP" in message) greet();
    const { event, id, error } = message;
    if (typeof event === "string") {
      const data = isFields(message["data"]) ? message["data"] : {};
      for (const listener of listeners) listener(event, data);
    }
    const call = id === undefined ? undefined : waiting.get(id);
    if (!call || id === undefined) return;
    waiting.delete(id);
    if (isFields(error))
      call.reject(new Error(typeof error["desc"] === "string" ? error["desc"] : "QEMU refused"));
    else call.resolve(message["return"] ?? null);
  };

  const run = (command: string, fields: ControlFields = {}, files: readonly number[] = []) =>
    new Promise<JsonValue>((resolve, reject) => {
      if (closed) {
        reject(closed);
        return;
      }
      const id = ++last;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`QEMU did not answer ${command}`));
      }, TIMEOUT_MS);
      waiting.set(id, {
        resolve(value) {
          clearTimeout(timer);
          resolve(value);
        },
        reject(why) {
          clearTimeout(timer);
          reject(why);
        },
      });
      const text = JSON.stringify({ execute: command, arguments: fields, id });
      write(new TextEncoder().encode(`${text}\n`), files);
    });

  return {
    hear(bytes: Uint8Array): void {
      line += decoder.decode(bytes, { stream: true });
      const lines = line.split("\n");
      line = lines.pop() ?? "";
      for (const each of lines) {
        if (!each.trim()) continue;
        const message: unknown = JSON.parse(each);
        if (isFields(message)) heard(message);
      }
    },
    /** Resolves when it takes commands. */
    async open(): Promise<void> {
      await greeting;
      await run("qmp_capabilities");
    },
    run,
    /** What `command` tells of itself. */
    async ask(command: string): Promise<ControlFields> {
      const answer = await run(command);
      return isFields(answer) ? answer : {};
    },
    onEvent(listener: (event: string, data: ControlFields) => void): void {
      listeners.add(listener);
    },
    close(error: Error): void {
      closed ??= error;
      for (const call of waiting.values()) call.reject(error);
      waiting.clear();
      refuse(error);
    },
  };
}
