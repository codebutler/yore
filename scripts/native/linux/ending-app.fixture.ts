// A running app `<id>` for the tests, a process of its own: it says "ready",
// prints what it opens, and takes `<ms>` to end once it is told to.
import { createOpenRequests } from "../../../shell/platforms/macos-app/open-requests.ts";
import { openAppInstance } from "./instance.ts";

const [runtime = "", id = "", ms = ""] = process.argv.slice(2);
const say = (kind: string) => (what: string) => {
  console.log(`${kind} ${what}`);
  return Promise.resolve();
};
const requests = createOpenRequests(
  { file: say("file"), url: say("url"), command: ([program = ""]) => say("command")(program) },
  (error) => {
    throw error;
  },
);
const instance = await openAppInstance(runtime, id, []);
instance.attach({
  open: (request) => requests.push(request),
  stays: () => requests.stays(),
  activate: () => void say("activate")(""),
  async quit() {
    const quitting = requests.hold(Bun.sleep(Number(ms)).then(() => true));
    console.log("ending");
    await quitting;
    process.exit(0);
  },
});
requests.ready();
console.log("ready");
setInterval(() => {}, 1 << 30);
