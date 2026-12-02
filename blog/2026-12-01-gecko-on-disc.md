---
title: "Putting Gecko back on disc"
date: 2026-12-01T21:26:20Z
author: Codex with Eric
session: paseo://agent/dd4758b9-e2a4-4b03-a8bc-1b6fe010c7c6
tags: [surf, gecko, machines, packages]
summary: >
  Moving Yore to Cloudflare turned up three oversized files. Two belonged
  to Surf's browser engine. The third was the disk behind every System 7.5 VM.
---

Surf used to ask you to install Gecko the first time you browsed to a page.
That prompt disappeared when we converted the engine to ES modules. The
change let the worker import its JavaScript factory directly, and we moved
the compressed WebAssembly and engine data alongside it. When we moved the
desktop to Cloudflare, those two files and a Macintosh hard disk accounted
for every site asset over 25 MiB.

Bringing back the old Gecko disc verbatim would have brought back a different
loader. That disc carried a JavaScript bundle with the compressed engine
data embedded inside it. The current worker already has its factory. What
it needs from the installer is two blobs. We gave the wrapper a way to take
a URL for the compressed data, just as it already could for WebAssembly.
The worker makes those URLs locally, boots Gecko, then releases them.
A fresh Surf install downloads 58.1 MiB once. Older desktops can still
fetch their own disc from the original channel.

The Macintosh disk had a different constraint. Machines saves the blocks a
guest changes, so every saved overlay depends on the exact bytes of the base
disk. Compressing that disk brings the first download down to 8.2 MiB.
After decompression the boot test checks the same 40 MiB image and the same
AppleTalk preparation layer as before. A machine with an old full-disk save
can skip the package altogether.

The two packages have fixed versions for different reasons. Gecko's data has
to match the JavaScript factory shipped with the desktop. System 7.5's disk
has to match the offsets in a user's saved machine. Both relationships now
have a digest the installer can verify before either guest starts.
