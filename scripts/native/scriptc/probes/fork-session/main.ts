// Does child_process.fork() of a module URL re-execute the single binary,
// with process.send IPC both ways? (A desktop session per process.)
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";

type Ask = { n: number };
type Answer = { doubled: number; argv: string };

const child = fork(fileURLToPath(new URL("./session.ts", import.meta.url)), ["--session=probe"]);
const answer = await new Promise<Answer>((resolve) => {
  child.on("message", (message: Answer) => {
    resolve(message);
  });
  child.send({ n: 21 } satisfies Ask);
});
console.log(`answer: ${String(answer.doubled)} ${answer.argv}`);
await new Promise<void>((resolve) =>
  child.on("exit", () => {
    resolve();
  }),
);
console.log("child exited");
