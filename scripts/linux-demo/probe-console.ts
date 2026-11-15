import type { WaylandCompositor } from "../../sdk/platform/vendors/wayland/compositor.ts";

export interface LinuxProbeConsole {
  write(bytes: string | Uint8Array): void;
  onData(callback: (bytes: string | Uint8Array) => void): () => void;
}

// These optional slots belong to the browser diagnostic scripts. Admission
// installs the console wrapper; compositor slots hold the actual provider value.
declare global {
  interface Window {
    __cc?: { out: { text: string }; send(command: string): void };
    __wlSess?: LinuxProbeConsole;
    __wlOut?: string;
    __comp?: WaylandCompositor;
    __linuxWlDebug?: boolean;
  }
}

export function admitLinuxProbeConsole(value: unknown): LinuxProbeConsole {
  if (typeof value !== "object" || value === null)
    throw new TypeError("Linux openConsole returned no console session");
  const write: unknown = Reflect.get(value, "write");
  const onData: unknown = Reflect.get(value, "onData");
  if (typeof write !== "function" || typeof onData !== "function")
    throw new TypeError("Linux console session lacks write/onData");
  return {
    write(bytes) {
      const result: unknown = Reflect.apply(write, value, [bytes]);
      if (result !== undefined) throw new TypeError("Linux console write returned a value");
    },
    onData(callback) {
      const unsubscribe: unknown = Reflect.apply(onData, value, [
        (bytes: unknown) => {
          if (typeof bytes !== "string" && !(bytes instanceof Uint8Array))
            throw new TypeError("Linux console emitted non-byte output");
          callback(bytes);
        },
      ]);
      if (typeof unsubscribe !== "function")
        throw new TypeError("Linux console subscription has no disposer");
      return () => {
        const result: unknown = Reflect.apply(unsubscribe, undefined, []);
        if (result !== undefined) throw new TypeError("Linux console disposer returned a value");
      };
    },
  };
}
