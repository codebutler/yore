# Omnia — A–Z browse + virtualized list

**Shows:** The Encyclopedia section with the new A–Z "Pinpointer" jump strip (A selected) browsing the full letter — "3,284 articles under A" in the status bar, where the list previously stopped at the first 300 entries (all A's). The results list is virtualized via @tanstack/virtual-core, so only ~30 rows exist in the DOM regardless of letter size.
**Area:** js/apps/omnia/ · js/components/virtual-list.js · vendor/tanstack-virtual/
**Used in:** PR #284 · commit (pending)
**Captured:** 2026-06-22

![Omnia A-Z letter strip browsing all A articles](./letter-browse.png)
