# Off-thread v86 — keyboard input reaches the guest

**Shows:** 86-DOS booting via SeaBIOS in the worker (left), then after typing `DIR` at the host: the guest echoes `dir` at its date prompt (right). Proves the host→worker keyboard path (DOM KeyboardEvent → v86 scancode translation on the host → `keyboard_send_scancodes` in the worker) drives the guest. Text-mode rendering works because the worker passes `use_graphical_text:true`, so VGA text renders onto the canvas (not a DOM `<div>`).
**Area:** js/apps/machines/backends/ (v86.js host input capture + v86-keymap.js + v86-worker.js)
**Used in:** PR (off-main-thread v86, #280) · commit pending
**Captured:** 2026-06-24

<table>
<tr>
<td><strong>Booted (worker)</strong><br><img src="./v86-86dos-boot.png" width="380" alt="86-DOS booted in worker"></td>
<td><strong>After typing DIR</strong><br><img src="./v86-86dos-typed.png" width="380" alt="guest echoes typed input"></td>
</tr>
</table>
