# Calc (SES) — the toolkit calculator confined in an SES Compartment

**Shows:** The "Calc (SES)" app showing "5" after 2 + 3 =. The SAME sdk/gui toolkit calc, loaded as CommonJS into an SES Compartment (fresh globalThis, no ambient DOM/network) and driven via an endowed DomHost that lives in the trusted realm. The app code cannot reach `document`.
**Area:** vendor/ses/ + js/apps/calc-ses/ + sdk/gui/
**Used in:** exploration branch (PR #391)
**Captured:** 2026-06-28

![Calc (SES) showing 5](./calc-ses.png)
