import type { Subprocess } from "../../../../vendor/unkernel/dist/web.mjs";
import type { FromWorker } from "./protocol.ts";

type DetachedProcess = Pick<Subprocess, "stdin" | "stdout" | "stderr" | "ended">;

export function spawnDetachedApp(
  vm: {
    spawn(
      file: string,
      args: string[],
      opts: { pty: false; user: string | undefined },
    ): Promise<DetachedProcess>;
  },
  cmd: string,
  user: string | undefined,
): Promise<DetachedProcess> {
  // The kw layer supplies the session environment via /etc/profile and the
  // /etc/profile.d scripts it sources. This shell reads POSIX login profiles.
  return vm.spawn("sh", ["-lc", cmd], { pty: false, user });
}

export async function watchDetachedApp(
  process: DetachedProcess,
  cmd: string,
  send: (message: Extract<FromWorker, { t: "exec-exit" }>) => void,
  startupMs = 5000,
): Promise<void> {
  const deadline = performance.now() + startupMs;
  const capture: { tail?: Uint8Array } = { tail: new Uint8Array(1024) };
  let length = 0;
  const forgetTail = setTimeout(() => {
    capture.tail = undefined;
  }, startupMs);

  let endedAt = 0;
  try {
    const [end] = await Promise.all([
      process.ended.then((status) => {
        endedAt = performance.now();
        return status;
      }),
      // Fast-exiting commands (e.g. missing program) may close their pipes
      // before teardown finishes; ignore stream cleanup rejections so we still
      // report the exit status and captured stderr.
      process.stdin.close().catch(() => {}),
      // The SDK discards canceled output as it pumps the connection.
      process.stdout.cancel().catch(() => {}),
      process.stderr
        .pipeTo(
          new WritableStream<Uint8Array>({
            write(bytes) {
              const { tail } = capture;
              if (!tail) return;
              const chunk = bytes.subarray(Math.max(0, bytes.length - tail.length));
              const discard = Math.max(0, length + chunk.length - tail.length);
              tail.copyWithin(0, discard, length);
              length -= discard;
              tail.set(chunk, length);
              length += chunk.length;
            },
          }),
        )
        .catch(() => {}),
    ]);
    const { tail } = capture;
    if (!tail || endedAt >= deadline) return;
    const code = end.type === "exit" ? end.code : end.type === "signal" ? 128 + end.signal : 0;
    if (code !== 0) {
      send({
        t: "exec-exit",
        cmd,
        code,
        stderrTail: new TextDecoder().decode(tail.subarray(0, length)),
      });
    }
  } finally {
    clearTimeout(forgetTail);
    capture.tail = undefined;
  }
}
