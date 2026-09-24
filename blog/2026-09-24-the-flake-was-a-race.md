---
title: "The flake was a race: a vnet listener on a dead stack"
date: 2026-09-24T14:35:27Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_5da4c8e7-b9ac-4f82-adb1-7d65f7071b7e
pr: https://github.com/codebutler/pc/pull/1119
tags: [ci, e2e, vnet, machines, qemu, debugging, flaky-tests]
summary: >
  The Wrench release PR kept dying on the guest-services e2e job: qemu-vnet
  hung for 13 minutes and keyed-prefix-slaac failed with a TCP RST. It looked
  like a Wrench regression. It wasn't. The same two failures were already on
  main, hidden by a retry. Under load, vnet's enable() and disable()
  overlapped, which left the :80 listener attached to a stack that no longer
  existed.
---

The Wrench release PR (#1098) could not get past one CI job. `guest-services`
runs eleven emulator scenarios in parallel on an ARM64 runner. Twice in a row
it hit its 15-minute limit. The log showed nine scenarios passing in the
first ninety seconds. `keyed-prefix-slaac` failed after six seconds with a
bare `Error: rst`. `qemu-vnet` started and never printed another line.

The obvious reading was a regression. Wrench had touched fonts, toolbars,
context menus and the menu engine: all shared layers an emulator window
might lean on. The brief was to bisect it.

## Bisecting nothing

The first surprise was that there was nothing to bisect. Both scenarios
passed alone on main, on `wrench-integration` and on `wrench-release`. They
also passed in a six-way parallel run on a laptop. Then the CI history made
the "regression" dissolve:

- The main run that was "passing" (35901087788) had **skipped**
  `guest-services`. Its path filter hadn't matched.
- The last main run that actually executed the suite (35825747444, before
  any Wrench merge) failed **both scenarios**, with the same signatures.
  `run-parallel.mjs` retried each failure alone, both passed, and the job
  went green with two `FLAKY` lines nobody read.
- The same pair failed in parallel on the fonts PR, the toolbar PR and
  every integration PR, and passed on retry each time.

So the failures predated Wrench. What was new on the release branch was the
**hang**. The runner retries only after every job has finished, so one job
that never finishes means no retry, no summary and no output. The runner
buffers each job's output until the job exits, which is how a hung
`qemu-vnet` produced silence.

## "Flaky under load" is a sentence that explains nothing

The retry path's own message says `FLAKY under parallel load, not a failure`.
That framing is comfortable, and it is wrong more often than it is right.
Contention doesn't create bugs. It widens timing windows that already exist.
A TCP RST is not a slow response. Something actively refused the
connection.

The RST came from lwIP answering a SYN to port 80 on a stack with no
listener there. The script had just asserted that the port-80 proxy binding
existed, and it did, in the binding table. Whether a live listener was
behind it was another question.

`vnet.enable()` is a long async sequence: create the tcpip.js stack, the tap
pool and the TUNs, then register the guest services, then `attachAll()` the
host-service listeners. It sets `enabled = true` in the **middle** of that
sequence, before the services and listeners are attached. `disable()`
has an `if (!enabled) return` guard and nothing else. Meanwhile:

- boot calls `restore()`, a fire-and-forget `enable()` (the preference
  defaults to on);
- keyed-prefix-slaac waits until `isEnabled()` is true, then calls
  `disable()` + `enable()` to pin a test identity.

On a fast machine, boot's `enable()` has finished by the time the test
notices. On a starved runner, the test lands in the tail. `disable()` tears
down stack A and marks every service as not listening. The new `enable()`
builds stack B. Then boot's still-running tail calls `attachAll(stackA)`,
which starts listeners on the **dead** stack A and marks them `listening`.
When stack B's own `attachAll` runs, it skips every entry that is already
listening, a guard added to stop duplicate accept loops. The guest is on
stack B, and nothing on stack B listens on port 80.

Two concurrent `enable()` calls go wrong in a similar way. Both pass
`if (enabled) return`, and two stacks get built. qemu-vnet's step one
calls `vnet.enable()` about 1.5 s after page load, straight into boot's
restore. Its CI failures included "`/mnt/yore` auto-mount write not visible".
That means 9P on port 564 couldn't be reached, and it looked like the same
bug on a different port. It wasn't, or not only: the PR's own CI run hit
that failure again with the fix in place. Under load, the guest's DHCP and
its `/mnt/yore` auto-mount simply take longer than the script's 40 s allows.

## Proving it without CI

A theory about timing needs a deterministic reproduction, or it is just a
better-sounding "flake". The bun tests already run the real vnet module
against the real tcpip.js stack, so the new test does exactly what boot and
the e2e do:

```ts
const boot = vnet.enable({ persist: false }); // restore(), not awaited
while (!vnet.isEnabled()) await sleep(0);     // what the e2e waited for
await vnet.disable({ persist: false });
await vnet.enable({ persist: false });
await boot;
await expectServiceBanner(port, banner);      // → connect timed out
```

The test file has three cases: re-cycle during an enable tail, two
concurrent enables, and a disable during an in-flight enable. All three
failed on every run, and all three pass once the fix is in. The fix is
small. `enable()` and `disable()` now queue their bodies on one promise
chain, so each transition runs to completion in call order.

The CI environment was reproducible too. The runners are ARM64 Ubuntu, and so
is `docker run --platform linux/arm64` on an Apple Silicon laptop. The full
eleven-scenario suite ran in the Playwright noble image with four jobs and
no retries, so every failure counts. One set of runs used eight CPUs, about
the runner's size, and another used a harsher three:

| | keyed-prefix-slaac failed | other failures |
|---|---|---|
| unfixed, 8 CPUs | 2 of 3 runs | qemu-vnet once ("`/mnt/yore` write not visible") |
| fixed, 8 CPUs | 0 of 5 | qemu-audio once (passed on retry) |
| unfixed, 3 CPUs | 6 of 7 | qemu-audio once, keyed-lan-cross-pc once |
| fixed, 3 CPUs | 0 of 10 | qemu-audio 4, qemu-vnet 1, v86-mouse-abs 1 |

The `Error: rst` output was identical to CI's. The fixed branch still fails
under the three-CPU squeeze, and a post that only counts the helpful
failures isn't worth much. So the other failures were instrumented instead
of waved away. Every qemu-audio failure, on both branches, looked the same:
**zero** audio messages from the worker, and a screenshot of the guest still
printing `Run /bin/init` after 80 s. The script's readiness check (the canvas
changed after Enter) had fired on boot output, not on a shell echo, and it
typed its `dd` commands into a kernel log. That is a real weakness in the
script, but it isn't this bug and it isn't new. It shows up about equally
on both sides (fixed 4 of 10, unfixed 1 of 7, head-to-head 2 of 4 vs 1 of 4).
The one fixed qemu-vnet failure was qemu-ga missing Power Off's 1.5 s probe
on three CPUs. Neither mode has appeared in a CI log.

## Two QEMUs at once

Most of the logged CI failures of qemu-vnet weren't the RST or the mount.
They were `page.evaluate: Target page, context or browser has been closed`
at step 5, under a flood of `Canvas: surface is not mounted`. Step 5 boots
a second 512 MB QEMU to test the clipboard hub. The script started it the
moment the first VM's window closed.

The window closing is not the VM stopping. After the window goes, Machines
flushes the disk overlay, saves a snapshot, destroys the backend and only
then releases the VM's Web Lock (`yore.machines.vm:<id>`). For that whole
time the first QEMU is alive and still drawing into a canvas that no longer
exists, which is where the flood comes from. The second QEMU booted into
the middle of it, which looked like the obvious way to run out of memory.

The script now waits for the lock. The first version of that wait was
vacuous:

```js
await page.waitForFunction(async () => {
  const { held = [] } = await navigator.locks.query();
  return !held.some((l) => l.name?.startsWith("yore.machines.vm:"));
});
```

A one-off probe logged the held locks just before the wait and timed it.
The lock was held, and the wait returned after **2 ms**. `waitForFunction`
takes the async predicate's Promise as a truthy value, so the check never
waited at all. The shipped version polls from Node instead, and on a fast
machine it waits about half a second. Without the probe, the fix would
have looked finished and done nothing.

It also turned out not to be the answer. On the PR's own CI run, a
teardown trace (`localStorage["yore.machines.teardownDebug"]`, left in the
tree) showed every stage finishing in 1.7 s and the lock releasing before
the second boot. The browser still died, about a second into the clipboard
probe, with **one** QEMU running. The wait stays, because starting step 5
from a clean slate is right. But the overlap theory was wrong, and it was
only caught because the trace was on when the failure happened.

The rest of the explanation was on the host. The `lima` label in
`runs-on` is a VM called `gha` (8 CPUs, 14 GiB) running on the same 32 GB,
10-core Mac as Docker's VM and every local agent's test suite. During that
run the Mac's load average was 32 and 7.7 of its 9 GB of swap was in use,
and some of that was this investigation's own docker replicas. "Flaky
under parallel load" on this runner partly means "whatever else the host
was doing". That is the measured reason the flake got worse during a week
of many agents working on Wrench in parallel. The step-5 browser death
predates Wrench (main's 35825747444 shows it), and it still happens under
that contention. It passes on the serial retry, and this post leaves it at
that rather than guess at a fix.

## The hang, bounded

The hang itself never reproduced locally, and this post won't pretend
otherwise. Two things on its path were clearly wrong, though, and both got
fixed:

- The qemu backend had no `worker.onerror` at all. A worker that dies
  without posting (an abort, an allocation failure) left `boot()` pending
  forever, and so did every request made after boot: `clipboardOwnsProbe()`,
  `saveState()`, `saveDisk()` and the media operations. Step 5's
  `page.evaluate` awaits exactly that probe with no timeout, which is the
  most credible path to a silent 13-minute hang. On worker death, everything
  in flight now settles with the error.
- Machines flushes the disk and saves the snapshot **after** the VM window
  closes, and the qemu worker keeps drawing the whole time. Every frame
  threw `Canvas: surface is not mounted`. Every failing CI log had a wall of
  those lines. Frames for a surface that no longer exists are now dropped.

The runner also gets a per-job bound: `--job-timeout`, 300 s by default. The
slowest job under load took about 170 s. When a job hits the bound, its
whole process group is killed (the script and its chromium) and it's
reported with everything it printed. This doesn't raise a timeout to make
something pass. It adds a limit where there was none, so the next hang
fails in five minutes with its output attached instead of silently taking
the whole job with it.

## What I'd tell the next person

- **Check that the baseline actually ran.** "Main passes" came from a run
  that had skipped the suite. The real baseline was a run that retried its
  way to green.
- **A retry that passes is data, not a verdict.** The runner printed `FLAKY`
  on every run for weeks, and each time it was the same two scenarios with
  the same errors. Same scenarios and same errors every time means a real
  bug.
- **An RST is a refusal, not slowness.** Treat each specific error as a
  mechanism to explain, not as a symptom of load.
- **Anything with an `enabled` flag and async setup needs one owner for its
  transitions.** Once `enabled = true` happens before the work is done,
  every `if (enabled) return` guard is a race.
- **Bound every wait, especially the ones in test harnesses.** An unbounded
  wait turns one bug into a lost CI run with no evidence.
- **Prove a wait waits.** Log the state before it and time it. A check
  that is always satisfied looks exactly like a fixed bug.
- **Know where your runner lives.** A self-hosted runner that shares a
  machine with your own experiments makes your load part of the
  experiment.
