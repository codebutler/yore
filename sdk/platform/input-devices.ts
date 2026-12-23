// The keyboards and pointers plugged into the computer, or built into it,
// where Yore runs on one that says so (Linux). Those on Bluetooth are
// bluetooth.ts's.

export interface InputDevice {
  /** Where it is plugged in: the same for as long as it is there. */
  readonly id: string;
  readonly name: string;
  readonly kind: "keyboard" | "mouse" | "touchpad";
  readonly builtIn: boolean;
}

export interface InputDevicesHost {
  read(): readonly InputDevice[];
  /** Hears one plugged in or pulled out. */
  subscribe(listener: () => void): () => void;
}

let current: InputDevicesHost | null = null;

export function bindInputDevicesHost(host: InputDevicesHost): () => void {
  if (current) throw new Error("The input devices are already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function inputDevicesHost(): InputDevicesHost | null {
  return current;
}
