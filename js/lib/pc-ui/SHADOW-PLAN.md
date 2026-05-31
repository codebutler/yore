# Shadow-root attachment plan — Phase 1 Window widget

Phase 1 (A1 agent) absorbs `cb-window` / `cb-body` into a `Window` pc-ui widget. The shadow boundary stays — it's mandatory per project rules — but the attachment mechanism moves from a custom-element `connectedCallback` to imperative `attachShadow()` inside the widget's `setup()`.

## How it works today (`cb-window.js` + `app-mount.js`)

1. `mountWindow({...})` (in `app-mount.js`) creates a `<cb-window>` element, sets attributes from the manifest, and resolves `manifest.styles` into `win._appSheets` (an array of `CSSStyleSheet` objects). It then appends the `<cb-window>` into `#content` (or a `<dialog>` for modals).
2. `<cb-window>`'s `connectedCallback` (in `cb-window.js`, line 423+) builds the titlebar light-DOM, then:
   ```js
   const body = document.createElement("cb-body");
   const shadow = body.attachShadow({ mode: "open" });
   if (this._appSheets) shadow.adoptedStyleSheets = this._appSheets;
   if (isMobile()) body.setAttribute("mobile", "");
   for (const c of bodyChildren) shadow.appendChild(c);
   this._contentRoot = shadow; // exposed as `win.$root`
   this.appendChild(body);
   ```
3. App code gets the shadow via `win.$root` and queries through it (`root.querySelector(...)`).
4. `defineApp` (in `pc-ui-dom/define-app.js`) then calls `makeEmotionInstance(win.$root)` and stashes the resulting `css()` on `activeCss.current` for the synchronous Solid render pass.

## Phase 1 contract for the new `Window` widget

The new `Window` widget builds the window chrome from `Box`/`Button`/`Icon`/etc. and attaches the shadow root imperatively in its `setup()`:

1. `Window` returns a `Box` for the outer frame (today's `<cb-window>` host) and stamps the titlebar + resize handle from regular pc-ui widgets. The frame `Box` carries the same attributes today's `<cb-window>` does — `app`, `name`, `label`, etc. — so the OS-level selectors (focus stack, taskbar lookups, layout helpers) keep working.
2. Inside `setup(frameEl)`:
   ```js
   const body = document.createElement("div");
   body.dataset.pcuiBody = "";
   const shadow = body.attachShadow({ mode: "open" });
   shadow.adoptedStyleSheets = appSheets; // same array app-mount resolves today
   if (isMobile()) body.dataset.mobile = "";
   frameEl.appendChild(body);
   ```
3. Bind the per-window emotion instance to that shadow root with `makeEmotionInstance(shadow)` (same call as today). Stash it on `activeCss.current` BEFORE running the user's component, just like `defineApp` does, so widget-generated CSS rules land inside the shadow.
4. Render the user's content (their pc-ui tree) into the shadow with `render(() => userComponent(), shadow)`.
5. Expose `$root` (the shadow) on the frame element for app-level queries that still pierce in (Playwright tests, etc.).

## Things to preserve

- **`adoptedStyleSheets` carries the shared base** (`base.css`, `icons.css`, `cb-window.css`'s body-host rules) plus the app's own sheet. `app-styles.js`'s `resolveAppSheets(manifest.styles)` already returns the right array; Phase 1 keeps that helper.
- **Theme tokens + cursor vars inherit through the shadow** (`:root` custom properties cross the boundary). Don't re-adopt `tokens.css` / `cursors.css` inside the shadow.
- **Mobile** flag rides on a `[mobile]` attribute on the body host — express overrides as `:host([mobile]) .foo {...}`.
- **`win.$root` and `win.setTitle` API** stays — apps already call these and Phase 1 isn't migrating apps.
- **The shadow stays `mode: "open"`** so Playwright locators continue to pierce it.

This plan is the contract; A1 implements it. The emotion instance binding (deliverable 1) and the variant prop conventions (`STYLE-CONVENTIONS.md`) are the other two pieces A1 needs.
