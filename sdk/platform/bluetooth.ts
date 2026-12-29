// The computer's Bluetooth, where Yore runs on a computer whose radio it may
// use (Linux with BlueZ). Elsewhere there is none.

export type BluetoothKind =
  | "headphones"
  | "speaker"
  | "keyboard"
  | "mouse"
  | "gamepad"
  | "tablet"
  | "other";

export interface BluetoothDevice {
  /** Its address (`38:18:4C:AA:BB:CC`). */
  readonly id: string;
  readonly name: string;
  readonly kind: BluetoothKind;
  /** It can type like a keyboard, although it is none by its kind. */
  readonly alsoTypes: boolean;
  /** The computer and it know each other. */
  readonly paired: boolean;
  readonly connected: boolean;
  /** 0 to 100, while it is heard; null otherwise, which does not say that it
   *  is out of reach. */
  readonly signal: number | null;
  /** 0 to 100, where it says. */
  readonly battery: number | null;
}

export interface BluetoothState {
  readonly on: boolean;
  /** The devices known, and those found while something looks for them. */
  readonly devices: readonly BluetoothDevice[];
}

/** What pairing needs of the user. */
export type PairingQuestion =
  /** Type `code` on the device itself; `typed` digits of it are. Nothing to
   *  answer. */
  | { readonly kind: "type-there"; readonly code: string; readonly typed: number }
  /** Does the device show `code` too? Any answer is yes. */
  | { readonly kind: "same-code"; readonly code: string }
  /** The code the device shows, or came with. */
  | { readonly kind: "code"; readonly digits: boolean }
  /** It can also type like a keyboard, which its kind does not say: may it be
   *  connected? Any answer is yes. */
  | { readonly kind: "also-types" };

export interface PairingHelp {
  /** Calls it off. */
  readonly signal: AbortSignal;
  /** Asks the user; null is no. `over` aborts when nobody waits for the answer
   *  any more. A further question takes the last one's place. */
  ask(question: PairingQuestion, over: AbortSignal): Promise<string | null>;
}

/** The device did not answer: it is off, or too far away. */
export class BluetoothReachError extends Error {
  override readonly name = "BluetoothReachError";
}

export interface BluetoothHost {
  /** Null until it is first read, and on a computer that has none. */
  read(): BluetoothState | null;
  subscribe(listener: () => void): () => void;
  /** Looks for devices until the returned function runs. */
  look(): () => void;
  setOn(on: boolean): Promise<void>;
  /** Connects a device, pairing with it first where it is new. Rejects with
   *  why not (`BluetoothReachError` when it did not answer). */
  connect(device: string, help: PairingHelp): Promise<void>;
  disconnect(device: string): Promise<void>;
  /** Forgets a device: it is new again. */
  forget(device: string): Promise<void>;
}

let current: BluetoothHost | null = null;

export function bindBluetoothHost(host: BluetoothHost): () => void {
  if (current) throw new Error("Bluetooth is already bound");
  current = host;
  return () => {
    if (current === host) current = null;
  };
}

export function bluetoothHost(): BluetoothHost | null {
  return current;
}
