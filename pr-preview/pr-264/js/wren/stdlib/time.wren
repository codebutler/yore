// Wall-clock time + sleep. Wren has System.clock built in (monotonic
// seconds), so this module exists for the things the VM can't do alone:
// the millisecond epoch (now) and yielding the fiber for a duration
// (sleep) — both bounce through ASYNCIFY so a script can pace itself
// without busy-waiting.

class Time {
  static now { Host.callJSON("time.now", null) }
  static sleep(ms) {
    Ensure.num(ms, "ms")
    return Host.callJSON("time.sleep", ms)
  }
}
