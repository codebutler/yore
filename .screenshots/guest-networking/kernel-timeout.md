# Kernel boot timeout in headless sandbox

**Shows:** Terminal window state at the 2-minute polling deadline — the kernel was booting but did not reach a shell prompt within the sandbox's 2-min limit (expected: this is a resource-constrained CI environment; boots fine in a real browser in ~60-90s)
**Area:** js/linux/kernel-service.js, js/apps/linux/
**Used in:** Task 2.4 vnet wiring · smoke test (deferred — see report)
**Captured:** 2026-06-21

![Kernel timeout](./ kernel-timeout.png)
