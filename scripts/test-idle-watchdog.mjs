import { spawn } from "node:child_process";

/** Run a command, stopping its whole process group if it stops producing output. */
export function runWithIdleWatchdog(
  command,
  args,
  {
    idleTimeoutMs,
    env = process.env,
    onStdout = (chunk) => process.stdout.write(chunk),
    onStderr = (chunk) => process.stderr.write(chunk),
  },
) {
  if (!Number.isInteger(idleTimeoutMs) || idleTimeoutMs <= 0) {
    throw new RangeError("idleTimeoutMs must be a positive integer");
  }
  const detached = process.platform !== "win32";
  const child = spawn(command, args, { detached, env, stdio: ["ignore", "pipe", "pipe"] });
  const stdoutDecoder = new TextDecoder();
  const stderrDecoder = new TextDecoder();
  let output = "";
  let idle = false;
  let closed = false;
  let spawnError;
  let idleTimer;
  let killTimer;

  function killGroup(signal) {
    if (closed || !child.pid) return;
    try {
      if (detached) process.kill(-child.pid, signal);
      else child.kill(signal);
    } catch (error) {
      if (error.code !== "ESRCH") throw error;
    }
  }

  function resetIdleTimer() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idle = true;
      killGroup("SIGTERM");
      killTimer = setTimeout(() => killGroup("SIGKILL"), 2000);
      killTimer.unref();
    }, idleTimeoutMs);
  }

  child.stdout.on("data", (chunk) => {
    onStdout(chunk);
    output += stdoutDecoder.decode(chunk, { stream: true });
    resetIdleTimer();
  });
  child.stderr.on("data", (chunk) => {
    onStderr(chunk);
    output += stderrDecoder.decode(chunk, { stream: true });
    resetIdleTimer();
  });
  child.on("error", (error) => {
    spawnError = error;
    const message = `${command}: ${error.message}\n`;
    onStderr(Buffer.from(message));
    output += message;
  });
  resetIdleTimer();

  return new Promise((resolve) => {
    child.on("close", (code, signal) => {
      closed = true;
      clearTimeout(idleTimer);
      clearTimeout(killTimer);
      output += stdoutDecoder.decode() + stderrDecoder.decode();
      resolve({ code: spawnError ? 1 : (code ?? 1), signal, output, idle });
    });
  });
}
