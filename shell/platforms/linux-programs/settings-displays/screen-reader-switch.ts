// The screen reader's switch: what is missing for it is installed first.
import { Checkbox, type Window } from "../../../../sdk/gui/toolkit.ts";
import { errorText } from "../../../../sdk/std/errors.ts";
import { computed, onCleanup, signal } from "../../../../sdk/std/signal.ts";
import { alertDialog } from "../../../../sdk/system/dialog.ts";
import { wantPackages } from "../../../../sdk/system/optional-packages.ts";
import {
  onScreenReaderChange,
  screenReaderOn,
  setScreenReader,
} from "../../../../sdk/system/screen-reader.ts";

export function screenReaderSwitch(parent: Window): Checkbox {
  const on = signal(screenReaderOn());
  const asking = signal(false);
  onCleanup(
    onScreenReaderChange(() => {
      on.set(screenReaderOn());
    }),
  );
  const turnOn = async () => {
    asking.set(true);
    try {
      const ready = await wantPackages(["orca", "espeak-ng"], {
        purpose: "What is on the screen is read aloud with this.",
        parent,
      });
      if (ready) setScreenReader(true);
    } catch (error) {
      void alertDialog(errorText(error), { title: "Screen Reader", parent });
    } finally {
      asking.set(false);
      on.set(screenReaderOn());
    }
  };
  return new Checkbox("Read the screen aloud")
    .tooltip("Super+Alt+S switches the screen reader from anywhere")
    .bindChecked(on)
    .bindEnabled(computed(() => !asking.get()))
    .onChange((checked) => {
      on.set(checked);
      if (checked) void turnOn();
      else setScreenReader(false);
    });
}
