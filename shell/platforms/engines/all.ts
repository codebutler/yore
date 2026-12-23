// The engines of every app, for a platform that runs them all.
import bindDoom from "./doom.ts";
import bindRetro from "./retro.ts";

export function bindWebEngines(): () => void {
  const releases = [bindDoom, bindRetro].map((bind) => bind());
  return () => {
    for (const release of releases) release();
  };
}
