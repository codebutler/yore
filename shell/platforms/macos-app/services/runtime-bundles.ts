// Runtime bundles: vendored scripts (a MIDI file parser) evaluated on the
// app's thread, read from the bundle's resources, where the build stages
// every vendored module the app names by URL (module-workers.ts). Given to
// an app whose code reaches sdk/platform/vendors/runtime-bundle.ts.

import { bindSeam } from "../../seams.ts";
import { bindRuntimeBundles } from "../../../../sdk/platform/vendors/runtime-bundle.ts";
import { nativeAudioAssets } from "../../../../sdk/platform/native/audio/assets.ts";
import { packagedResourceRoot } from "../packaged-resources.ts";
import type { SingleAppBinding } from "../runtime.ts";

const bindBundles: SingleAppBinding = () => {
  const read = nativeAudioAssets(packagedResourceRoot());
  const loaded = new Map<string, Promise<void>>();
  return bindSeam("bindRuntimeBundles", () =>
    bindRuntimeBundles((url) => {
      let pending = loaded.get(url);
      if (!pending) {
        pending = read(url).then((bytes) => {
          // A vendored script given only `window`, as the desktop runs it
          // (scripts/native/desktop.ts); its module parameters stay undefined.
          // oxlint-disable-next-line typescript/no-implied-eval
          new Function(
            "window",
            "process",
            "require",
            "module",
            "exports",
            new TextDecoder().decode(bytes),
          ).call(globalThis, globalThis);
        });
        loaded.set(url, pending);
      }
      return pending;
    }),
  );
};
export default bindBundles;
