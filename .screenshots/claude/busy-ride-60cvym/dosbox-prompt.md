# DOSBox persistent C: on the hoisted wasm-fs mirror

**Shows:** DOSBox booted to C:\> on the /Home/Library/DOS-backed drive after the mirror hoist to js/wasm-fs (createVfsMirror). Verified in-session: `echo bridge-test > HELLO.TXT` appeared in the VFS, and a VFS-side INBOUND.TXT appeared on live C:.
**Area:** js/apps/dosbox/, js/wasm-fs/
**Used in:** PR #203 · commit 03a6fc72
**Captured:** 2026-06-11

![DOSBox C: prompt](./dosbox-prompt.png)
