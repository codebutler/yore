// The taskbar's pins, for an app that changes them (Filer's icon menu): files
// in a folder the desktop follows, so what is pinned here appears there.
import { bindQuickLaunch, quickLaunchDependencies } from "../../../taskbar/quick-launch.ts";
import { createQuickLaunchInstance } from "../../../taskbar/quick-launch-instance.ts";
import type { SingleAppBinding } from "../../macos-app/runtime.ts";

const bindPins: SingleAppBinding = () => {
  const instance = createQuickLaunchInstance(quickLaunchDependencies);
  const unbind = bindQuickLaunch(instance);
  return () => {
    unbind();
    instance.dispose();
  };
};
export default bindPins;
