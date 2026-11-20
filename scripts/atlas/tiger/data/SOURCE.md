# NADCON grids (NAD27 to NAD83)

- `us_noaa_conus.tif` (173,029 B): https://cdn.proj.org/us_noaa_conus.tif
- `us_noaa_alaska.tif` (524,798 B): https://cdn.proj.org/us_noaa_alaska.tif
- Retrieved 2026-11-12 from the PROJ-data CDN (grids dated 2019-12-28).
- "NAD27 (EPSG:4267) to NAD83 (EPSG:4269). Converted from conus/alaska."
- Derived from work by NOAA. Public Domain.

Two float32 planes (latitude offset, longitude offset; arc-seconds; longitude
positive east), Deflate, predictor 3. Read by `../datum.ts`; fetched once and
committed, never fetched at runtime.
