# Production hosting

On each push to main, deploy-cloudflare.yml stages tracked site files and uploads them as a version of the yore-computer Worker. Matching files use Workers Static Assets. Files above the 25 MiB limit go into pc-previews under production/blobs/<sha256>. The Worker version contains the matching path-to-hash map. Uploading blobs first keeps the previous version usable during deployment. Retain blobs referenced by versions you may roll back to. Previews continue to resolve base/ and pr-*/ independently.

The workflow reuses the preview deployment secrets and initially serves only the workers.dev hostname printed by Wrangler. It can run on the existing Workers plan. Static asset requests are free. Large file reads, missing paths, and the separate package service can incur Worker request charges, and R2 charges separately for its operations and storage.

## Cutover

1. Check the workers.dev deployment on a cold browser and reload. Verify service worker control, cross-origin isolation, and the desktop. Check a byte range on the classic Mac disk image. Check the upgrade path in a browser with an existing desktop when switching the apex.
2. Activate the yore.computer zone in the Worker account. Before changing registrar nameservers, compare all DNS records with the current provider, including mail and verification records, and coordinate DNSSEC if enabled. Save the previous Pages records for fallback.
3. Set the GitHub Actions repository variable YORE_CLOUDFLARE_DOMAIN to yore.computer and dispatch Deploy Yore to Cloudflare on main. The deployment token needs Workers Routes Edit for the zone. The workflow installs the yore.computer/* route over the existing apex DNS record. Enable proxying on the apex record to send requests through that route. Verify the HTTPS apex, an existing browser session, and the www redirect.
4. Set YORE_DISABLE_GITHUB_PAGES to true after verification to retire publishing to gh-pages.

For an application rollback, roll back the yore-computer deployment in Cloudflare Workers. For a hosting rollback, clear YORE_DISABLE_GITHUB_PAGES, dispatch the GitHub Pages deployment and verify the fallback is current. Switch the existing apex record to DNS-only to bypass the Worker. Clear YORE_CLOUDFLARE_DOMAIN and remove the Worker route when retiring it.
