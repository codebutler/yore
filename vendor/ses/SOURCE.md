# ses (Hardened JavaScript / SES shim)

Vendored from the npm `ses` package, **v2.2.0**.

`ses.mjs` is the prebuilt, self-contained ESM shim (`node_modules/ses/dist/ses.mjs`,
copied verbatim). Importing it for side effect installs the `Compartment`,
`lockdown`, and `harden` globals. We use `Compartment` to run app code (e.g.
`js/apps/calc-ses/`) confined: a fresh globalThis with NO ambient DOM/network,
endowed only with a host capability object. `lockdown()` (realm-wide intrinsic
hardening) is intentionally NOT called by the demo app — that is a one-time
boot decision; a Compartment denies ambient authority without it.

## Rebuild
```sh
bun add -d ses              # pin the version
cp node_modules/ses/dist/ses.mjs vendor/ses/ses.mjs
```
