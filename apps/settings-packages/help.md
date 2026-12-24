# Packages

Packages is the control panel for **disc packages** — large,
optional content (like the Omnia reference library) that downloads on demand
instead of shipping with the system.

## What you see

Each row is one package in the catalog, showing:

- **Name** and the **app** that uses it.
- **Size** of the disc image.
- **Status**: _Not installed_, _Installed_, or _Update available_.

## Actions

- **Install** — downloads the package, verifies it, and mounts it as a
  read-only disc under `/Discs`. A Setup wizard shows progress.
- **Update** — appears when a newer version is available. Replaces the
  installed disc with the new version.
- **Remove** — ejects the mounted disc and moves its image to the Trash,
  freeing the storage. (This is the same as deleting the `.iso` in Filer
  under `/Home/Library/packages/Discs`.) When an app is using the package, it
  asks first and names what would be shut down. Reinstall any time from this
  panel.

Packages are downloaded once and then work offline. Removing one only
deletes the local copy — it can always be reinstalled.
