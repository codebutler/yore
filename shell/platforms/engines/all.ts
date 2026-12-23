// The engines of every app, for a platform that runs them all.
import bindRetro from "./retro.ts";

export function bindWebEngines(): () => void {
  const releases = [bindRetro].map((bind) => bind());
  return () => {
    for (const release of releases) release();
  };
}
