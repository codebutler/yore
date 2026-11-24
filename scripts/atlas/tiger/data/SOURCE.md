# NADCON grids (NAD27 to NAD83)

- `us_noaa_conus.tif` (173,029 B): https://cdn.proj.org/us_noaa_conus.tif
- `us_noaa_alaska.tif` (524,798 B): https://cdn.proj.org/us_noaa_alaska.tif
- Retrieved 2026-11-12 from the PROJ-data CDN (grids dated 2019-12-28).
- "NAD27 (EPSG:4267) to NAD83 (EPSG:4269). Converted from conus/alaska."
- Derived from work by NOAA. Public Domain.

Two float32 planes (latitude offset, longitude offset; arc-seconds; longitude
positive east), Deflate, predictor 3. Read by `../datum.ts`; fetched once and
committed, never fetched at runtime.

# NADCON grid (Old Hawaiian to NAD83)

- `us_noaa_hawaii.tif` (192,395 B, sha256
  `9b6ea84f0d1e8cbf619aec5eb361bb735b95bf42c5f5085c3342d2e53d2bbfe6`):
  https://cdn.proj.org/us_noaa_hawaii.tif
- Retrieved 2026-11-22 from the PROJ-data CDN (grid dated 2019-12-28).
- "Old Hawaiian (EPSG:4135) to NAD83 (EPSG:4269). Converted from hawaii."
  281 × 201 samples every 0.025°, from 161°W 23°N to 154°W 18°N.
- Derived from work by NOAA. Public Domain.

Same layout as the two above. Read by `oldHawaiianToNad83` for a TIGER/Line
county whose .prj names the Old Hawaiian datum (2007 First Edition: Hawaii,
Kalawao, Kauai and Maui counties).
