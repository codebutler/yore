# Security

Manage script permissions, export a browser profile for the native desktop, and reauthorize imported host folder grants.

## Permissions

When a script first tries to control an app — launching it, quitting it, or sending it commands — you're asked to allow or deny it. (Read-only queries never prompt.)

- **Always** — scripts may control the app without asking again.
- **Never** — scripts are always denied for the app.
- **Ask** — forgets the saved choice; the next attempt prompts again.

## Scripts from elsewhere

The first time you run a script that was not written in Scribe on this computer — a neighbor's, a download, one from an archive or a disc — you're asked whether it may run, with its name and where it is. The answer is kept for that exact script: moving or renaming it changes nothing, and a changed copy is asked about again. Saved answers are listed under **Programs Acting as You**; **Ask** forgets one. **Run** in Scribe is not asked about: you have the script in front of you.

## Profile Transfer

In a web browser, **Export Profile Archive…** writes one verified `.yoreprofile` archive containing preferences, service databases, `/Home` files and version history (whether backed by OPFS or IndexedDB), encrypted identity keys, Linux disk journals, local media uploads, and the NDK cache.

Choose a unique passphrase of 16 to 1024 characters to encrypt your identity keys inside the archive. Keep other apps idle while exporting — if any store changes mid-export, the export cancels cleanly rather than writing an inconsistent snapshot.

On the native desktop, imported browser folder grants (`yore-host-mounts`) appear under **Imported Folder Grants**. Choose the matching local folder to reauthorize and mount it, or dismiss it.
