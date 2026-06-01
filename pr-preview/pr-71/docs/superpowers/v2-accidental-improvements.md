# v2 accidental improvements — decide later

Cases where the v2 rewrite **added a feature/behavior v1 doesn't have**. Per the
"match v1 exactly, never improve" rule, these are **removed for parity now** — but
the idea is recorded here so we can come back and decide whether to add it back
**deliberately** (project-wide, intentional, properly wired) instead of losing a
good idea to a parity sweep.

When the **functional line-by-line** or **adversarial review** phase of a workflow
finds a v2-only addition (something v1 lacks), the agent **logs an entry here AND
removes it for parity** — don't silently delete it.

Format per entry: what it is · where · what v1 does instead · disposition · decision (TBD).

---

## Menu keyboard accelerators
- **What:** the v2 `Menu` widget rendered a right-hand accelerator column (`Ctrl+N` / `Ctrl+O` / `Ctrl+Q`).
- **Where:** `js/lib/pc-ui/widgets/menu.tsx` (accelerator column render).
- **v1 does instead:** menus are **label-only** — `js/menu.js` + `css/cb-menu.css` have no accelerator/shortcut concept at all.
- **Disposition:** REMOVED from the render for v1 parity (widget holes-fix round). The `MenuItem.accel` field is **kept in the interface** (accepted-but-not-rendered) so re-enabling is non-breaking.
- **Decision (TBD):** add deliberately as a project-wide feature wired to the keyboard broker (`js/keyboard.js`), or drop the field entirely? Accelerators are a genuinely useful desktop-OS affordance.

## Round "?" help button
- **What:** a circular "?" help/support button — the Button `help` variant.
- **Where:** `js/lib/pc-ui/recipes/button.ts` ("Classic round '?' help button") + `ButtonVariant` "help" in `js/lib/pc-ui/widgets/button.tsx`.
- **v1 does instead:** v1 has no round-? help button; the button `data-kind`/variant CSS in `css/base.css` is DEAD (no markup ever rendered these variants — see the widget-parity audit). The real v1 buttons are the plain `button` + `.cb-dialog-btn.primary`.
- **Disposition:** flagged. Verify it isn't used by any v2 app; remove from the button parity sample / variant set for strict v1 parity when Button is finalized.
- **Decision (TBD):** keep a help-button affordance deliberately (where would it live — dialog corner? window chrome?), or drop the variant.

## Little icons on alerts / banners
- **What:** v2's Banner / Dialog(alert) render a small leading glyph (info/warning/etc.).
- **Where:** `js/lib/pc-ui/widgets/banner.tsx` / `dialog.tsx` (confirm exact source during banner/dialog parity).
- **v1 does instead:** v1 alerts (`js/dialog.js` + `css/cb-dialog.css`) and banners are text-only — no leading icon.
- **Disposition:** flagged; remove the leading icon for v1 parity when banner/dialog are finalized.
- **Decision (TBD):** add status icons deliberately (info/warn/error) as a v2 affordance, or stay text-only like v1.
