# Vendored @tanstack/table-core — provenance

Vendored by `vendor/tanstack-table/build.sh` on 2026-05-22T12:14:08Z.

**Do not hand-edit files in this directory — re-run `build.sh` instead.**

`@tanstack/table-core` is the framework-agnostic state core for
TanStack Table v8. It exposes `createTable`, the row-model helpers
(`getCoreRowModel`, `getSortedRowModel`, `getFilteredRowModel`, etc.),
and column / sorting / sizing utilities. It does **not** render — the
`<cb-table>` component in `js/components/cb-table.js` consumes the
state and renders the DOM itself.

- Upstream: https://github.com/TanStack/table
- Version:  8.21.3
- Tarball:  `@tanstack/table-core@8.21.3` shasum 2977727d8fc8dfa079112d9f4d4c019110f1732c
- License:  MIT (see `LICENSE`)

Layout:
- `lib/index.mjs` — single-file ESM bundle. Imported statically by
  `js/components/cb-table.js`.

Reproduce:
```
vendor/tanstack-table/build.sh
TABLE_VERSION=8.21.3 vendor/tanstack-table/build.sh
```

Updating: bump `TABLE_VERSION` in `build.sh` (or pass via env), re-run,
commit the diff. The script bails loudly if upstream restructures
`build/`.
