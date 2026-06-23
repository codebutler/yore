# Server

Inspect and control the live web server that hosts your published site to
other people on the network. Pages are authored in Weave and published to
`/Home/Library/Web/Public`, which is what Server serves.

## Status

- See the server's hostname, public key, and document root.
- Turn serving **on** or **off** with the toggle. While off, visitors
  can't reach your site.
- Review totals: number of requests, unique peers, and the last request
  time.

## Live KV

The key/value store your pages read and write at runtime (for example hit
counters or guestbook entries). Visitors generate this data — it is
separate from your authored content.

- **Refresh** to reload the current values.
- **Clear all** to wipe the store.

## Files

A read-only view of the files currently being served from
`/Home/Library/Web/Public`. To change them, publish from Weave.

## Request Log

Every request the server has answered, newest first. The log is kept in
memory only and is cleared on reload.

- **Refresh** to update the list.
- **Clear log** to empty it.
