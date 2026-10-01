import { bindAppRuntime } from "../../apps.ts";
import { createAppRuntime } from "./app-runtime.ts";
bindAppRuntime(
  createAppRuntime({
    catalog: {},
    events: { processesChanged() {}, servicesChanged() {}, onWindowClosed: () => () => {} },
    scheduling: {
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      scheduleFrame: () => () => {},
    },
    windows: { showHideMilliseconds: 0, close: async () => true },
    createFactoryContext: () => {
      throw new Error("Tray-only test does not launch apps");
    },
    loadDevelopmentHost: async () => {
      throw new Error("No development host");
    },
  }),
);
