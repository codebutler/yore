// The engines of every app, for a platform that runs them all.
import bindDoom from "./doom.ts";
import bindFlash from "./flash.ts";
import bindRetro from "./retro.ts";
import bindWasm4 from "./wasm4.ts";

export function bindWebEngines(): () => void {
  const releases = [bindDoom, bindFlash, bindRetro, bindWasm4].map((bind) => bind());
  return () => {
    for (const release of releases) release();
  };
}
