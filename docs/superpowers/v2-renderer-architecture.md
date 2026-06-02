# v2 Renderer Architecture — the settled north star

Decided with Eric, 2026-06-02. This governs the system-chrome rebuild and every
future workflow that touches chrome, the window-manager, or the renderer. The
acceptance test below is the bar.

## The invariant (acceptance test)
> Swapping the renderer implementation at a **single injection point** must yield
> **pixel-identical** output for everything — windows, desktop, taskbar, menus,
> dialogs — with **zero changes** to chrome, app, or widget code. A canvas
> renderer is the motivating second implementation.

We are NOT building the canvas renderer now. We are keeping the architecture so a
canvas renderer is *feasible later by touching one place* — and re-inventing
nothing the browser already gives us in the meantime.

## 1. The scene is the inert ElementSpec — unchanged
The renderer-agnostic scene is the EXISTING inert `ElementSpec` tree: primitives
map to tags (`Box→div`, `Text→span`) and carry `StyleObject` data + `data-*` +
`on` handlers. **This does not change.** Both renderers consume the same spec
tree (the DOM renderer builds DOM; a canvas renderer would interpret div=box,
span=text and paint the style data). Do not invent a new scene format; do not
touch the primitives.

## 2. The DOM renderer is a THIN wrapper over the browser — re-invent nothing
The browser keeps doing the **cascade, layout, measurement, paint, and event
bubbling**. We build NO cascade resolver, NO layout engine, NO measure engine.
Emotion + the browser CSS engine style exactly as today. The renderer's services
are thin pass-throughs (`measure` → `getBoundingClientRect`; window-mechanics →
the DOM ops; events → native listeners mapped to spec `on` handlers). A future
canvas renderer would implement those services with its own machinery — that is
the *only* place that work ever happens, and only if/when we build it.

## 3. One renderer interface, one injection point
All rendering/measure/hit-test/paint/event-dispatch/window-mechanics is a single
**Renderer interface**. The concrete DOM renderer is chosen at ONE injection
point at boot. Nothing else imports `document` or the concrete renderer. Adding a
canvas renderer = implement the interface once + change that one line.

## 4. Style resolution is node-local
A node's computed style is a pure function of (its own `style:{}`, its own
hover/active/focus state, its own `data-*` attrs, the `:root` token table, and
inherited props from its parent). **Keep**: theme tokens (`var(--…)`),
pseudo-classes (`:hover/:active/:focus`), attribute-driven (`&[data-state]`).
**Ban**: descendant / parent / child selectors (`& .child`) — they force
tree-matching, the one thing that would make a canvas resolver expensive. The
~27 existing descendant sites get refactored so each child spec carries its own
style/recipe; a lint rule (report→error) keeps them out. (For the DOM renderer
the browser handles all of this regardless — the ban is purely to keep a future
canvas backend cheap.)

## 5. Chrome = privileged SES compartments (model A)
System chrome (taskbar, desktop, start-menu, menus, dialogs, **and the
window-manager**) runs as **SES compartments — privileged "apps"** — NOT in the
host realm. SES makes `document` genuinely absent there, so no-DOM is *enforced*,
not lint-checked, and cannot regress. This **reuses the existing app machinery**
(compartment + module-map + the renderer realizing app specs); the only new thing
is the **elevated capability set** in the chrome compartment's module map that
regular apps don't get:
- window-mechanics controller (create/list/z/move/resize/minimize/restore/maximize — by STATE),
- app launch / registry (launch / appsByKind / quit),
- tray + notification registry,
- the global keyboard broker,
- renderer mount / measure / hit-test for sub-mounts (floats, reactive lists).

**The load-bearing rule:** every capability hands back **inert data / handles —
never a host object.** This is the exact discipline the keyboard + canvas SES
escapes violated (raw `KeyboardEvent`, raw 2D ctx). A window handle is an opaque
id + state, not a DOM node; `measure` returns a rect of numbers; **live
interactions (drag, pointer, keyboard) arrive as inert event projections across
the membrane** (the keyboard-broker pattern). Get this right and chrome
*cannot* touch or leak the host; the entire escape surface is this one small,
once-audited capability set.

## The single host-realm seam
The ONLY host-realm (DOM-touching) code: the renderer + the capability-service
implementations + the one boot root-bridge. Everything else — apps AND chrome —
is a compartment that emits specs + calls capability-scoped services. The
privilege boundary is the capability set, nothing more.

## Migration shape (detailed by the design pass)
1. Build the renderer service interface + the elevated capabilities (thin DOM
   pass-throughs + inert projections) in the host seam.
2. Move each chrome unit into its privileged compartment; rewrite it to emit
   specs + call capabilities, ZERO direct DOM. Verify pixel + behavioral vs v1.
3. Refactor descendant selectors → node-local; add the lint rule.
4. Flip the lint: `js/system/**` chrome is DOM-banned (now SES-enforced too).

Relates to [[pc-os-facade-host-object-leak]] (the inert-capability rule is the
whole safety model), [[port-parity-audit-procedure]] (each migrated unit is
verified to zero), and the renderer-agnostic acceptance test above.
