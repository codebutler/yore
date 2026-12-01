// Only the owner may evaluate browser modules that bind or open profile storage.
// Native hosts enter runDesktop directly with their process-owned profile.
import { enterBrowserProfile } from "./browser-profile.ts";

const startup = new AbortController();
const own = await enterBrowserProfile();
const desktop = import("./browser-desktop.ts");
const started = desktop.then((module) => module.boot(startup.signal));
own(async () => {
  startup.abort();
  await started;
  await (await desktop).stopForHandoff();
});
await started;
