# Linux ABI-mismatch error (proactive check)

**Shows:** Starting Linux when the published guest image's ABI is older than the vendored engine now fails fast with a real message in the Terminal tab ("The Linux system image is out of date for this version of pc and needs to be rebuilt — … (engine ABI 9, image ABI 1)") instead of an opaque `[object Event]` + a silently-hung boot.
**Area:** js/packages/linux-channel.js (exact-match ABI guard) · js/linux/kernel-service.js (worker-death surfacing)
**Used in:** PR #(pending) · commit (pending)
**Captured:** 2026-07-10

![Linux terminal tab showing the ImageTooOldError message in red](./linux-abi-mismatch-error.png)
