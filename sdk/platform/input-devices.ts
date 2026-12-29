// The keyboards and pointers the computer has, where Yore runs on one that says
// so (Linux). Which on Bluetooth it could have besides is bluetooth.ts's.

export interface InputDevice {
  /** Where it is plugged in: the same for as long as it is there. */
  readonly id: string;
  readonly name: string;
  readonly kind: "keyboard" | "mouse" | "touchpad";
  readonly builtIn: boolean;
  readonly bluetooth: boolean;
}

/** What a keyboard can type by, in xkb's names: `de` and `nodeadkeys` (no
 *  variant is ""). */
export interface KeyboardLayout {
  readonly layout: string;
  readonly variant: string;
  readonly name: string;
}

export interface InputDevicesHost {
  read(): readonly InputDevice[];
  /** Every layout there is, by name. */
  layouts(): Promise<readonly KeyboardLayout[]>;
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
