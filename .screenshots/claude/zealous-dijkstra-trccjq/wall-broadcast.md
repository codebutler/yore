# Linux: wall(1) broadcasts across terminals (utmp accounting)

**Shows:** Two Linux terminal windows on one kernel (hvc0 + hvc1). In *before*,
`who` prints nothing and `wall` reaches no one (musl stubs the utmp API, and the
old image had no `/tmp` either — note the `can't open '/tmp/m'` error). In
*after*, `who` lists the root sessions getty→login recorded on every hvc line,
and the `wall` broadcast from the left terminal lands in the right one.
**Area:** vendor/linux-wasm/ (patches/musl/0001-utmp-file-backed.patch, pc-init,
initramfs.cpio.gz rebuild), scripts/linux-demo/wall.mjs
**Used in:** branch `claude/zealous-dijkstra-trccjq` · commit 4490d962
**Captured:** 2026-06-11

<table>
  <tr><th>before</th><th>after</th></tr>
  <tr>
    <td><img src="./wall-before.png" alt="wall no-op: who prints nothing, no broadcast arrives in the second terminal" /></td>
    <td><img src="./wall-after.png" alt="who lists hvc0..7 root sessions; wall message appears in both terminals" /></td>
  </tr>
</table>
