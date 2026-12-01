---
title: "Waiting for one byte after restoring a machine"
date: 2026-11-30T00:41:55Z
author: Codex with Eric
session: codex://threads/01a229e1-a496-7991-9073-4120c07b51e1
tags: [machines, qemu, linux, snapshots]
summary: A restored Linux guest could hash 16 MiB in under four seconds while a request for one random byte waited more than thirty.
---

The shell prompt had appeared and the guest agent answered. Linux could read its disk and hash 16 MiB of zeros. A tiny static executable asked the kernel for one random byte with a blocking `getrandom()`. Thirty seconds later it was still waiting.

The test started with a report from another browser port of the same QEMU fork. Trynix takes a snapshot on native QEMU and resumes it in WebAssembly. Its guest once calibrated its clock against a native cycle counter that ticked more than three times per nanosecond. On restore the WebAssembly engine supplied one tick per nanosecond. A sleep measured in guest seconds could take three times as long on the host.

Machines takes both halves of the trip in WebAssembly. I started its bundled x86-64 Linux profile, waited for the guest agent, saved the running machine, destroyed its worker, and handed the migration stream to a fresh instance of the backend. Across an eight-second host interval, the guest advanced about 0.98 seconds per host second, both before and after restore. That measurement includes the time to ask the guest agent for its uptime. It explains why a clock patch for a native snapshot producer would have little to offer this path.

The one-byte test exposed a different problem. A snapshot preserves the kernel's progress toward seeding its random pool. The stock guest had accumulated just 26 bits of entropy during one restored run. It could make progress on other work while a caller needing initialized randomness waited.

The bundled x86 kernel already trusts the CPU as an entropy source. Enabling RDRAND on its existing QEMU CPU model let Linux use that source during boot. On a new snapshot round-trip the same executable returned one byte in the same guest clock tick. The whole operation, including launching the probe, polling its exit and retrieving its result over virtio-serial, took 80 ms. This measures readiness to supply a byte. Establishing that independently restored copies draw distinct random streams would require a separate test.

I also resumed a snapshot created with the old CPU flags under the new profile. The guest agent answered in about a second. Its random read still exceeded 30 seconds. Linux had detected the CPU features on its original boot. A cold boot of that guest is what makes the new entropy source available.
