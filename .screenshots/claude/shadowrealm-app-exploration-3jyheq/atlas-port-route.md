# Atlas port — route planner + pushpin, functional verification

**Shows:** the ported Atlas window after: searching "chic" → jumping to Chicago,
dropping a pushpin ("Test Pin"), switching to Route mode, and clicking two points —
the A/B endpoints, the blue highway route, and the statusbar mileage ("Route: 100 mi
via highways") all render correctly, driven end-to-end through the toolkit toolbar
buttons (ToolButton `data-active` binding) into the DOM-owning canvas engine in
`dom-host.js`.
**Area:** js/apps/atlas/
**Used in:** PR #430 · epic #420 Wave 3 (atlas toolkit port)
**Captured:** 2026-07-09

![Atlas route planner with a dropped pushpin and a computed highway route](./atlas-port-route.png)
