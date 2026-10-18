# Browser storage owner preflight

`inspectBrowserProfileOwners()` from `scripts/profile/inspect-browser-profile.ts` enumerates IndexedDB database names, Cache
Storage names and a count of local settings. It opens no database, cache, row,
handle or stored value. In a service-worker-controlled desktop, the user can
invoke it from the browser console with
`await (await import(new URL('scripts/profile/inspect-browser-profile.ts', location.href))).inspectBrowserProfileOwners()`.
The result stays in memory; the function does not log or export the profile.

The classification is deliberately conservative:

| Owner | State | Work before full activation |
| --- | --- | --- |
| `yore-vfs` | Section available | Stage and validate every inode, version, fork and part. |
| `yore-identity`, `yore-netfs` | Section available | Stage the encrypted identity and verify its key pair. |
| `yore-nostr`, `yore-netweb`, `yore-program-beacon`, `yore-program-chirp`, `yore-program-wire`, `yore-program-chat` | Section available | Stage preferences and service database rows. |
| Legacy `yore-beacon`, `yore-chirp`, `wire`, `yore-chat` | Legacy copy check | Verify the one-time copy into `yore-program-*` completed without skipped rows. |
| `yore-host-mounts` | Reauthorization required | The browser's directory handles cannot grant access to a native process. Ask the user to pick those folders again. |
| `yore-linux-disk-*` | Transfer required | Carry every mode's incremental disk journal. |
| `yore-media-local-v1` | Transfer required | Carry locally uploaded media bytes and validate their content hashes. |
| Any other database or cache | Unknown | Investigate and either transfer it or record an explicit user decision before activation. |

“Section available” means an export/staging implementation exists; it does
**not** mean a section has been captured, validated or activated for this user.
All listed owners outside that state appear in `uncovered`. The caller must
also verify actual section receipts, cross references and application journals
before claiming a complete profile migration. If the browser cannot enumerate
its databases or caches, preflight fails rather than assuming no data exists.
