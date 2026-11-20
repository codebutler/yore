// The fixture app's entry: its instance publishes the Wren service that
// wren.ts declares (the generator checks the two agree).

import type { DemoPlace } from "./wren.ts";

/** The app's instance; `echoes` counts the calls that reached it. */
export function create() {
  const instance = {
    echoes: 0,
    wrenService: {
      echo: (text: string): string => {
        instance.echoes++;
        return `demo: ${text}`;
      },
      place: (name: string): Promise<DemoPlace> => Promise.resolve({ name, miles: name.length }),
    },
  };
  return instance;
}
