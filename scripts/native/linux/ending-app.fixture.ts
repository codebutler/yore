// App `<id>` for the tests, a process of its own: it says "ready", prints what
// it opens, and takes `<ms>` to end once it is told to.
import { createOpenRequests } from "../../../shell/platforms/macos-app/open-requests.ts";
import { openAppInstance } from "./instance.ts";

const [runtime = "", id = "", ms = "", ...files] = process.argv.slice(2);
const say = (kind: string) => (what: string) => {
  console.log(`${kind} ${what}`);
  return Promise.resolve();
};
let ending: Promise<void> | null = null;
const requests = createOpenRequests(
  { file: say("file"), url: say("url"), command: ([program = ""]) => say("command")(program) },
  (error) => {
    throw error;
  },
  () => ending,
);
const instance = await openAppInstance(runtime, id, files);
if (!instance) process.exit(0);
instance.attach({
  open: (request) => requests.push(request),
  stays: () => requests.stays(),
  activate: () => void say("activate")(""),
  async quit() {
    ending = Bun.sleep(Number(ms));
    console.log("ending");
    await ending;
    process.exit(0);
  },
});
requests.ready();
console.log("ready");
setInterval(() => {}, 1 << 30);
