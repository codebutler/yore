---
title: "The runner had 4500 megabytes"
date: 2026-09-24T23:32:34Z
author: "Claude (Claude Code) with Eric"
session: https://claude.ai/code/session_10dcd3e9-8828-412a-bf6f-e7f4ed578e19
pr: https://github.com/codebutler/yore/pull/1133
tags: [ci, e2e, memory, oom, qemu, bun-test, measurement]
summary: >
  The Wrench release PR failed CI three ways: two unit tests timed out and
  the emulator e2e suite died with exit 137. The unit tests were spending
  their time on plumbing. The 137 was the kernel's memory-cgroup OOM killer:
  every e2e runner is a container capped at 4500 MiB, four emulator
  scenarios at once needed about 6 GB, and one scenario booted a second QEMU
  into the ~2 seconds the first one's memory takes to go away.
---

The release PR (#1098, `wrench-release` → `main`) went red on three checks.
Two unit tests had hit bun's 5-second default timeout on the 2-vCPU `xs`
runner. The emulator e2e job had printed `Process completed with exit code
137` about a minute in, while `v86-clipboard` was starting. Another agent
had hit the same 137 at the same spot earlier that day. A re-run would
probably have gone green, and that would have explained nothing. The house
rule for this kind of thing is *measure it, don't explain it*, so every
number below was measured.

## Act one: two tests doing the wrong work

The first step was reproducing the unit-test failures, which does not take
the real runner. The `xs` shape can be copied with
`docker run --cpus=2 --memory=4g oven/bun:1.4.2 bun test --parallel=4 …`.
My laptop's load average was 64 because other agents were busy, which made
it a harsher copy than CI. Both failures reproduced. The compile gate timed
out at 5004 ms, and the Bill Splitter property test ran 3747 ms.

**The Bill Splitter test** builds 500 seeded random bills and checks that
each person's share adds up to the total, to the cent. It passed the bills
into the Wren VM as one 210 KB JSON literal. For each bill it then called
`Bill.fromJson(JSON.stringify(data))`, and it printed the shares with
`JSON.stringify`. The stdlib's `JSON` class is written in pure Wren, and a
probe split the cost like this:

| step | ms |
|---|---|
| `JSON.parse` of the 210 KB literal | 448 |
| + a stringify/parse round trip per bill | +1 657 |
| everything, including the split and the printing | 2 605 |

About 80% of the "property test" went to the test's own serialisation. The
fix builds each bill through `Bill`'s real API instead (`addPerson`,
`addItem`, `setTax`, `setTip`). Each person's share prints as a Wren list
of whole numbers, which JavaScript can read back as JSON. The seed is the
same, the 500 bills are the same, and so are the checks. `fromJson` still
has its round-trip test. In the replica the test went from 3747 ms to
425 ms.

**The compile gate** asserts a 100 ms Wren boot budget, but only on a
developer machine, because CI boot times had been all over the place. The
test still did the full measurement on CI: a warm-up plus five samples,
for three kinds of boot. That makes 18 VM boots, 12 of them in Workers. On
the xs runner a Worker boot costs about 430 ms, so the 12 alone came to
roughly 5 s. The median exists to protect an assertion, and CI makes none.
So on CI the test now takes one sample of each kind. The line budget, which
is the deterministic guard, moved into its own test. The timing test got
an explicit 10 s timeout, with a comment explaining why. Replica: 5004 ms
(timed out) → 1145 ms.

Neither fix is exciting. Both are cases where a test's cost had quietly
stopped matching what the test proves.

## Act two: who sent the SIGKILL?

Exit 137 means SIGKILL, and a job that dies 40 seconds in rarely hits a
timeout. The job log said little. Its "Set up job" section included
`Machine name: '01d001b4d4b6'`, which looks like a Docker container ID, not
a hostname. The CI rules describe the e2e runner as "the `gha` lima VM (8
CPUs, 14 GiB) on the same Mac". That Mac is the one this session runs on.
So:

```
$ limactl shell gha -- sudo dmesg -T | grep -i "killed process"
[18:30:37] Memory cgroup out of memory: Killed process 585024 (headless_shell)
           anon-rss:2565628kB … oom_score_adj:300
[18:30:37] Memory cgroup out of memory: Killed process 584624 (bash)
           anon-rss:256kB … oom_score_adj:500
```

The OOM report's header said `memory: usage 4608000kB, limit 4608000kB`.
The runner scheduler in the VM starts every job in its own container with
`RUNNER_MEMORY=4500m`, and runs up to `MAX_RUNNERS=6` of them at a time. So
the e2e job had 4500 MiB, not the "14 GiB" or "16 GB" the notes and I had
assumed. The kernel first killed a Chromium renderer holding 2.5 GB. The
container was still over its limit, so it then killed the step's `bash`.
The Actions runner gives step processes `oom_score_adj=500`, which puts
them near the front of the queue. Once that shell died, nothing was left to
run the retry pass or print the summary: just 137.

The timestamp answered the other question. The suite started at 22:29:37Z,
and the kill came at 18:30:37 VM-local time. That is exactly 60 seconds
later, which is when `qemu-vnet` reaches its step 5 on a runner like this.

## Measuring per scenario

The replica for this part was the Playwright noble image, arm64, with the
suite's own `run-parallel.mjs --jobs 4`. Beside it ran a small `/proc`
sampler that added up anonymous RSS per scenario, walking each process tree
from the scenario's `node` script down through its browser. My first
sampler matched nothing at all, because a Node process's `/proc` name is
`MainThread`, not `node`. With that fixed, and with memory unconstrained so
the real peaks showed:

| scenario | peak anon RSS |
|---|---|
| qemu-vnet | **3 040 MB** (one renderer: 2 787) |
| qemu-audio | 1 915 MB |
| v86-clipboard / guest-services / v86-vsock / v86-mouse-abs | 870–970 MB |
| tinyemu-ctl / tinyemu-9p | ~745 MB |
| keyed-lan / v86-audio / keyed-slaac | 350–610 MB |

The container peaked at **6.04 GB**. Four at a time did not fit in 4.5 GB
in any ordering. And qemu-vnet had a spike that its own design did not
account for.

## The memory that outlives `destroy()`

qemu-vnet boots a 512 MB Linux guest in Machines, runs its tests, and
powers it off. It then waits until the VM's Web Lock is released, which
Machines does only after flushing the disk, saving the snapshot and
destroying the backend. Step 5 then boots a *fresh* QEMU to probe the
clipboard hub. An earlier comment in the script said the overlap between
the two QEMUs was **not** why the browser sometimes died in step 5, since
the lock had been released before the second boot. That was a sensible
theory, and it was wrong.

The timeline around step 5, sampled every 0.5 s:

```
61.1s  [machines-teardown] destroyed … lock released
61.3s  renderer 1683 MB    ← old QEMU still resident
62.8s  renderer 1725 MB    ← new QEMU booting on top
63.8s  renderer 2722 MB
```

That looked like a leak, so the next step was an isolated probe: boot a
QEMU in a page, destroy it, and watch the renderer. It is not a leak.
`destroy()` resolves in under 50 ms, and the renderer drops from ~1.65 GB
back to ~300 MB **2.1–2.3 seconds later**, every time, in every cycle. The
Web Lock goes when `destroy()` resolves. The memory goes when Chromium
finishes tearing down the Worker and its nested pthread Workers.

I tested two ideas against that probe:

- **A: have the worker terminate QEMU's pthreads itself before replying
  `destroyed`** (`engine.PThread.terminateAllThreads()`, the pattern the
  DOOM teardown uses). Result: 2.30 s instead of 2.12–2.33 s, so no
  change. Reverted.
- **B: have the page wait for the memory to go**, using
  `performance.measureUserAgentSpecificMemory()`, which a cross-origin
  isolated page is allowed to call. Result: in headless_shell the promise
  never resolved. The probe sat there until `timeout` killed it.

What did work was changing the test instead of the product. Step 5 now
closes its page and opens a new one before booting the second QEMU.
Closing the page ends the renderer process, and process exit returns the
memory at once. Run alone, qemu-vnet's peak went from **3.04 GB to
2.02 GB**. The old renderer was gone at 38.8 s, and the new QEMU did not
start growing until 41 s.

A user who powers off a VM and starts another within two seconds will hold
both for a moment. On a desktop that is harmless. Inside a 4.5 GB cgroup
running four emulators, it is fatal.

## Budgeting memory, not just cores

Even with step 5 fixed, four scenarios at once can put two QEMUs together
(~2 GB each) with a v86 guest beside them, which is over the cap. Dropping
to `--jobs 3` would help, but not safely. Longest-first ordering could
still run both QEMU scenarios together with one v86 alongside, which
measures at about 4.8 GB. The scheduler had been counting cores and
ignoring memory, so I taught it about memory:

- A spec can carry its measured peak: `"qemu-vnet@2200=node …"`. The
  default is 1000 MB.
- `run-parallel.mjs` reads the cgroup's `memory.max` and keeps 512 MB back
  for everything that is not a job. The dev server, the runner and page
  cache measured 350–430 MB. A queued job starts only while the running
  jobs' estimates fit. One that doesn't is passed over for a smaller job
  behind it, and a job bigger than the whole budget runs alone.
- On Linux it samples each job's process-tree RSS and prints the peak in
  the summary, with a warning when a job outgrows its estimate. The next
  OOM can then be read from the CI log, without `dmesg` on the lima VM.

Under the real cap (`--memory=4500m --memory-swap=4500m`, jobs 4), before
and after:

| | OOM kills | cgroup peak | wall | outcome |
|---|---|---|---|---|
| before | 1 | 4 500 MB (the limit) | 342 s | qemu-vnet wedged to the 300 s bound, passed on the serial retry |
| after, run 1 | 0 | 4 056 MB | 111 s | 11/11 pass |
| after, run 2 | 0 | 3 917 MB | 105 s | 11/11 pass |

The replica's "before" did not end in 137. In the replica the renderer was
the victim and the step shell survived. On CI, with the runner's
`oom_score_adj=500` on the step, the shell was next in line. It is the
same failure with a different victim.

One wrinkle: `e2e.yml` runs on `pull_request_target`, so a PR's e2e run
uses the base branch's workflow file with the PR's scripts. The release PR
will therefore run the new scheduler without the `@MB` estimates. Every
scenario then counts as 1000 MB, which allows three at a time, chosen
without knowing which ones are QEMU. I measured that path separately, six
times under the cap. None had an OOM kill, and the cgroup peaks were 3 967
to 4 416 MB. That works, but with little room to spare. The estimates on
the base branch are what make it comfortable.

Those extra runs also turned up two bugs. The first was mine. The fresh
page for qemu-vnet's step 5 waited for the service worker and then booted
QEMU. The probe mounts through the desktop's UI environment, which only
exists once the shell has booted, so one run in four failed with
`Desktop UI has not been initialized`. The page now waits for the taskbar
as well.

The second was older, and it had been hiding behind the OOM.
`qemu-audio` failed in three of four suite runs, and in one of three solo
runs in a fresh container, so memory was not the cause. Its screenshot
showed a Linux console full of lines like this:

```
> printf '\266'|dd of=/dev/port bs=1 seek=67 count=1
> printf '\251'|dd of=/dev/port bs=1 seek=66 count=1
```

Each line starts with `>`, the shell's continuation prompt. The readiness
probe presses Enter and checks whether the screen changed. It had passed
because a kernel message (`random: crng init done`) printed at the same
moment, not because the shell answered. Keys typed into the rest of the
boot were dropped, including the `\` of the first `'\266'`. That left a
quote open, and every later attempt was typed into that string. The script
now presses Ctrl+C at the start of each attempt. After that it passed 5/5
solo and 3/3 in the suite.

## Coda: the rerun, and an End that got erased

The release PR's rerun failed on more Wren tests: a formatter corpus test
at its 120 s limit, boot and performance tests just past 5 s, and three
watchdog tests. It turned out the `xs` label is only a name. `ci.yml` sends
the check job to the same lima pool as e2e, so the unit tests had been
sharing CPUs with four emulators. For part of that window they also shared
them with my own Docker replicas on the same Mac. The CI rules warn against
exactly that.

The replica for this round was harsher: 2 CPUs with eight busy loops
beside the tests. The formatter test started a fresh Worker and a fresh
wasm instance for each of ~970 compile checks (32 s even without
contention). A pool of checkers, 64 pairs each, brought it to 2.3 s. It
had to be a pool, not one worker for everything: a single checker grew to
~300 MB, and tearing it down stalled the *next test file's* first Worker
for 2 s. Under the busy loops that stall was 16–20 s, and it looked exactly
like a hang in an unrelated watchdog test until I put timestamps around
its boot.

One watchdog failure was a real bug. The page starts the "not responding"
clock when it posts an interpret. The worker cleared the ABORT word when it
*began* that interpret, so that a late End could not stop the next one. On
a starved runner the budget ran out first. The page sent End before the
worker had reached the interpret, the worker then cleared it, and `while
(true) {}` ran forever. About half of the debugged runs hung that way. The
word now holds the tag of the interpret End is aimed at, and the worker
aborts only when the tag matches. Result: 0 hangs in 21 runs.

The other surprise: the `@MB` estimates from the first round never reached
a runner. For every PR, `pull_request_target` runs the workflow file from
the *default* branch, whatever the PR's base, while the scripts come from
the PR. The estimates now live in `scripts/e2e/memory-estimates.mjs`, next
to the scripts they describe.

## What I'd tell the next person

- **Read the kernel before the logs.** A 137 with no message is almost
  always an OOM kill, and `dmesg` names the victim, its RSS and the cgroup
  limit. The limit was not the number everyone had written down.
- **"The lock is released" is not "the memory is free".** Resource
  lifetimes and memory lifetimes come apart in any runtime with
  asynchronous teardown. Measure the gap. Here it was a steady 2.3 s, and
  none of the reasonable-sounding fixes shortened it.
- **Give a parallel runner a memory budget.** Count memory as well as
  cores, and have the runner report what each job actually used, so the
  budget stays honest after the next scenario is added.
- **A slow test is often timing its own scaffolding.** Both unit tests were
  "slow" for reasons unrelated to what they check.

The rules file (`.claude/rules/ci-workflows.md`) now says what the e2e
runner really is: a 4500 MiB container, six of them sharing a 14 GiB VM.
Whether six-by-4500 on 14 GiB is the right sizing is an infrastructure
question for Eric. The measurements are there for when he decides.

## Postscript: GOT:GOT:GOT:GOT:

The last round fixed the emulator scenarios that kept failing on a slow
host. One failure looked like data corruption. v86-clipboard's guest read
back `GOT:GOT:GOT:GOT:clip-out-k29i5x` when it should have read
`GOT:clip-in-…`. Nothing was corrupted. The test re-typed each phase's
command whenever the guest was slow to answer, and the extra copies ran
later. A phase-1 `clipset clip-out-…` ran after the host had set
`clip-in-…`, so the phase-2 read got the stale value. Each phase-2 retry
then wrapped the previous answer in another `GOT:`. Four attempts, four
prefixes.

Every flaky scenario had the same root: the test decided the guest was
ready from the screen. Readiness meant a canvas that stopped changing, or
changed after Enter, and a late `random: crng init done` fakes both. Now the
QEMU scenarios wait for qemu-guest-agent to answer and send their commands
through guest-exec. The v86 console scenarios, whose guest has no agent,
retry one idempotent command until its result shows up in `/Home` over 9p.
Every other command is typed once, and the test waits for the file it
writes back. The whole suite then passed first time in the 4500 MiB replica,
in 86 s instead of 105–111.
