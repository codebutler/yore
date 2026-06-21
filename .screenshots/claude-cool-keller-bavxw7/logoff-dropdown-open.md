# Log Off dialog — dropdown open over the modal

**Shows:** The cb-select action dropdown opened inside the modal "Log Off pc" panel, rendering correctly above the dialog (previously hidden behind the native <dialog>'s top layer). Options: Log off / Lock / Factory reset.
**Area:** js/menu.js (menu parents into the topmost open <dialog>), js/boot-session.js
**Used in:** PR #257 · branch claude/cool-keller-bavxw7
**Captured:** 2026-06-21

![Dropdown open above the modal dialog](./logoff-dropdown-open.png)
