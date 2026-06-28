# Disc installer error page — failure handling

**Shows:** The Setup wizard's error page after an install failure (checksum mismatch).
**Area:** js/apps/installer/ + js/packages/install.js
**Used in:** PR (pending) · branch claude/iso-installer-failure-handling-9czics
**Captured:** 2026-06-28

Before: a "Retry" button sat next to Cancel, and Cancel did nothing (the window
stayed open). After: Retry is gone, the progress bar is frozen (no longer the
indeterminate sweep), and Cancel dismisses the wizard.

<table>
  <tr><th>Before</th><th>After</th></tr>
  <tr>
    <td><img src="./installer-error-before.png" alt="Error page with Retry button"></td>
    <td><img src="./installer-error-after.png" alt="Error page without Retry, frozen bar"></td>
  </tr>
</table>
