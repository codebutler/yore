# BoxedWine guest profiling

The Yore BoxedWine build contains an opt-in, buffered profiler. Events stay in
WASM memory during the measured interval and are written to `/d_drive` only
when profiling stops, so individual events never cross the worker boundary.

Run the mIRC Connect-dialog profile against `dev-server.py`:

```sh
MIRC_PROFILE=1 MIRC_NO_TRACE=1 MIRC_NO_SHOTS=1 \
  node scripts/e2e/mirc-nag-repro.mjs http://127.0.0.1:8000
```

The harness downloads these files to `/tmp/mirc-nag-repro`:

- `wine-debug-connect-ipc-trace.json`: Chrome/Perfetto JSON containing every
  guest scheduler slice, browser callback gap, syscall, correlated Wine request
  queue/handler/reply span, and resolved write file path.
- `wine-debug-connect.log`: folded guest CPU stacks, weighted in microseconds.
- `wine-debug-connect-ipc-stacks.folded`: folded client stacks at Wine request
  boundaries, weighted by request count.
- `wine-debug-connect-ipc-summary.csv`: per-opcode request latency totals.

For Wine's built-in trace, write stderr to worker-local MEMFS and retrieve it
once after the dialog opens:

```sh
MIRC_WINEDEBUG=+timestamp,+all \
MIRC_WINEDEBUG_FILE=/d_drive/wine-debug.log \
MIRC_OPEN_CONNECT=1 MIRC_NO_TRACE=1 MIRC_NO_SHOTS=1 \
  node scripts/e2e/mirc-nag-repro.mjs http://127.0.0.1:8000
```

This produces `wine-debug-connect-wine-debug.log`. Do not combine `+all` with
the low-overhead profiler for timings: Wine's trace formatting substantially
changes this emulated workload.
