# Choose Components — single required disc

**Shows:** The Setup wizard's Choose Components page now appears even when an
app declares a single disc. The lone "Sample Disc" component is required, so it
renders pre-checked and disabled (dimmed check, no toggle) — the user can only
proceed with Next or back out with Cancel.
**Area:** js/packages/install.js (installCore) · js/apps/installer/
**Used in:** branch claude/installer-component-selection-z5ekfe
**Captured:** 2026-07-10

![Choose Components page with one required, pre-checked, disabled component](./choose-components-single-required.png)
