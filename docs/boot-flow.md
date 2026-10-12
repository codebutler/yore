# Desktop boot

The browser entry is `boot.js`; browser and native hosts share
`shell/run-desktop.ts` and `shell/boot.ts`. Progress represents milestones,
not downloaded bytes or an estimate of time remaining. There is no minimum
loading duration. Login pauses progress rather than pretending to load.

## Browser runtime

1. `index.html` runs `boot-theme.js` to restore the accent before CSS paints.
   Fonts, shell styles, and the legacy MIDI/Matter scripts load with the page.
2. `boot.js` mounts `renderer/dom/boot-progress.js`, a JavaScript-only screen
   that works before TypeScript transpilation is available. Both loading modes
   use the same segmented readout, with a reserved percentage row; adoption
   preserves the existing elements so the layout does not jump.
3. Production registers `sw.js` and waits for control. The worker transpiles
   TypeScript and supplies isolation headers. A first visit to a host without
   COOP/COEP headers reloads once to isolate the document. A returning visit
   normally starts controlled; a hard refresh can need one soft reload.
   Session flags prevent reload loops. Without service-worker control boot
   fails visibly; without isolation after that reload it proceeds degraded.
   Vite removes a leftover production worker and serves TypeScript itself.
4. The same screen reports module loading while `shell/main.ts` and its static
   import graph load. Browser storage, files, identity and PDF bindings install;
   input/preferences and the selected DOM or Skia UI host initialize. The
   desktop runtime owns app/window services and their rollback. No desktop
   shell or Startup apps run yet.
5. Main adopts the early curtain, installs base sheets and cursor URLs, then
   initializes the VFS: IndexedDB, standard Home folders and legacy folder
   migrations. Font readiness releases the window renderer on a frame; it no
   longer adds a fixed 500 ms delay. This gate starts before login so login
   itself can render.

## Identity: first boot versus later boot

`runBootSession()` owns the mobile display notice and identity gate. On a
small touch display the notice precedes login unless previously dismissed.
Identity is loaded or generated in local storage. A first-time identity without
a screen name opens Log On; `?user=Name` can supply that name for automation.
A returning named identity skips Log On. Log Off sets a session flag and reloads;
that flag forces Log On even for an existing name, then clears after acceptance.
No shell, network tray, desktop icons or Startup items start until this completes.

## Desktop readiness (shared across hosts)

1. Install cursor/meta tracking and engine, painter, mesh and file-picker
   providers. Seed/migrate defaults: file types, renamed aliases, Wrench examples,
   desktop shortcuts, Quick Launch, welcome stickies, Startup aliases, Shared,
   website, music, documents and games. Version checks skip completed seeds on
   later boots; reconciliation and applicable migrations still run. User data
   is preserved according to each seed's existing policy.
2. Discover app providers (including Wren droplets) before resolving desktop
   and Quick Launch aliases. Mount taskbar/background and notify the renderer. Register the YoreNet tray
   and begin auto-connect if enabled. Start virtual-network restore and remembered
   host-folder remounts in the background. Neither internet availability nor
   folder permission prompts gate the desktop.
3. Initialize window policy, desktop icons and the saved wallpaper. Install
   desktop menus, shortcuts, virtual desktops, Run, screensaver policy,
   clipboard, scripting bridges and awareness.
4. Await the initial Quick Launch pin read so the bar is populated before reveal.
5. Open `/Home/Library/Startup` entries sequentially in name order. The screen
   reports the current item. Individual launch failures log and continue.
   `?welcome=0` suppresses the whole folder; `?welcome=1` exercises it under
   automation. Defaults currently include the welcome sticky, Tips and Buzz;
   returning boots respect the user's folder and app preferences.
6. Finish tray bootstrap, await the browser font reveal gate, report Ready,
   and fade away the curtain. The fading curtain immediately stops intercepting
   pointer input. Arm UI sounds and dispatch any launch/invite URL only after
   the reveal handoff. Preview builds asynchronously add their watermark.

Wallpaper startup and Startup item launch promises are awaited; this does not
mean every application's remote content or embedded engine has finished loading.
Background network/remount work remains owned by the desktop and is awaited on
shutdown so it cannot outlive its filesystem bindings.

## Why the old sequence felt inconsistent

The curtain was mounted only after the TypeScript graph and UI host loaded,
leaving early loading without status. Its gradient did not always have an
opaque base. A separate 500 ms font timer controlled window visibility. Startup
apps ran before desktop icons, wallpaper, clipboard and scripting were ready;
Quick Launch populated independently. The existing progress readout was unused.
The current sequence exposes early loading, orders prerequisites before apps,
awaits pins and font readiness, and keeps the desktop covered through assembly.

Fatal browser boot errors replace the screen with `boot-failure.js`. Desktop
startup errors roll back acquired services; main then disposes its runtime/host.
Login cancellation caused by native shutdown returns without treating it as a
boot failure.
