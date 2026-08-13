// Worker half of sab-waitasync-wake.html (#859). Runs ALL rounds inside ONE
// onmessage task — never yields to its event loop, like BoxedWine's main loop.
// Phase 1: plain rounds. Phase 2: rounds with allocation churn (the GC-coupled
// starvation seen in the boxedwine trace). Results go INTO the SAB.
onmessage = (ev) => {
  const ctrl = new Int32Array(ev.data);
  const round = () => {
    const t0 = Date.now();
    Atomics.store(ctrl, 0, 1);
    Atomics.notify(ctrl, 0);
    while (Atomics.load(ctrl, 0) === 1) {
      Atomics.wait(ctrl, 0, 1, 250);
    }
    const us = (Date.now() - t0) * 1000;
    if (us > Atomics.load(ctrl, 2)) Atomics.store(ctrl, 2, us);
    Atomics.add(ctrl, 1, 1);
  };

  Atomics.store(ctrl, 3, 1);
  for (let i = 0; i < 1000; i++) round();

  Atomics.store(ctrl, 3, 2);
  let sink = null;
  for (let i = 0; i < 1000; i++) {
    sink = new Uint8Array(512 * 1024); // churn like a 487KB frame per round
    sink[0] = i & 0xff;
    round();
  }
  void sink;

  // Phase 3 — app-shaped: a huge resident buffer (BoxedWine TOTAL_MEMORY is
  // 512MB), then ONE ~30s task that busy-spins (wasm-like, no yield) between
  // rounds. This is the state during which the app's renderer main thread
  // freezes (#859): worker mid-task for tens of seconds, main GC-ing.
  const ballast = new Uint8Array(512 * 1024 * 1024);
  ballast[0] = 1;
  Atomics.store(ctrl, 3, 3);
  const tEnd = Date.now() + 30000;
  let spinSink = 0;
  let lastBeat = 0;
  while (Date.now() < tEnd) {
    const spinUntil = Date.now() + 100;
    while (Date.now() < spinUntil) spinSink += Math.sqrt(spinSink + 2);
    // App-shaped: the blocked worker posts heartbeat messages mid-task
    // (pc-wm.js heartbeat() per 250ms wait slice) — 212 of these sat
    // buffered during a real stall. Symptom or trigger? This tests it.
    if (Date.now() - lastBeat > 250) {
      lastBeat = Date.now();
      postMessage({ beat: lastBeat });
    }
    round();
  }
  void ballast[0];
  void spinSink;

  Atomics.store(ctrl, 3, 99);
};
