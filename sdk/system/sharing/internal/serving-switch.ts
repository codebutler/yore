// A service's master switch: kept in storage, which the whole system shares, so
// that it is read at once, and published as a bus property. Where Settings is a
// process of its own, the one that serves hears it switch there.
import { systemPreference } from "../../../platform/system-preferences.ts";
import {
  onLocalStorageKeyChange,
  readLocalStorage,
  writeLocalStorage,
} from "../../../platform/storage.ts";
import { property, type BusProperty } from "../../bus.ts";

export interface ServingSwitch {
  readonly state: BusProperty<boolean>;
  readonly set: (on: boolean) => boolean;
  /** Reads it, and again whenever another process changes it, until released.
   *  Storage is bound by then, which it may not be as this module loads. */
  readonly follow: () => () => void;
}

/** The switch under `key`; `first` is how it stands before the user has said
 *  anything. */
export function servingSwitch(key: string, topic: string, first: () => boolean): ServingSwitch {
  const stored = systemPreference(key);
  const read = () => {
    const value = readLocalStorage(stored);
    return value === null ? first() : value === "1";
  };
  const state = property(topic, read());
  return {
    state,
    set(on) {
      writeLocalStorage(stored, on ? "1" : "0");
      state.set(on);
      return on;
    },
    follow() {
      const show = () => {
        state.set(read());
      };
      show();
      return onLocalStorageKeyChange(stored, show);
    },
  };
}
