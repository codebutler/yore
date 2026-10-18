import type { DevHookHost, DevHooks } from "./dev-hooks.ts";

type DevHookWindow = Window & Partial<DevHooks>;

/** The only module that exposes optional debugging hooks on the page. */
export const browserDevHooks: DevHookHost = {
  set(name, value) {
    Object.assign(window as DevHookWindow, { [name]: value });
  },
  get(name) {
    return (window as DevHookWindow)[name] as DevHooks[typeof name] | undefined;
  },
};
