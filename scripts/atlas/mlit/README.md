# Atlas Japan historical overlays

Atlas converted, dated, simplified and quantized these Ministry of Land, Infrastructure, Transport and Tourism (MLIT) National Land Numerical Information releases. The original rights holders retain their rights. Spatial accuracy and historical completeness vary by source. Source archives retrieved December 1, 2026. These overlays are for historical reference. The source maps and reported dates can contain errors and delays. MLIT does not intend the source data for navigation, survey or certification. MLIT describes the limitations and attribution requirements in its [legacy content terms](https://nlftp.mlit.go.jp/ksj/other/agreement_02.html).

- [N05 passenger rail](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N05-v2_0.html), nationwide 2022 release. Noncommercial use only. MLIT identifies JTB Publishing as a source rights holder.
- [N06 expressways](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N06-v2_0.html), nationwide 2022 release. The dated network is noncommercial. The separate permission for a release-year snapshot does not cover time-series use.
- [N03 administrative boundaries](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-v2_2.html), historical prefectural snapshots for January 1, 1920 and October 1 of 1950, 1955, 1960, 1965, 1970, 1975, 1980, 1985, 1995 and 2000. This catalog marks these releases 商用可 under the legacy terms. The catalog omits Okinawa for 1955, 1960, 1965 and 1970. The reader also includes the [annual series through January 1, 2023](https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N03-2023.html). The catalog gives the legacy commercial-use permission through 2017 and labels releases from 2018 onward open data. Where several snapshots have the same calendar year, Atlas uses the last one. The fiscal 2005 and 2008 releases have reference dates in 2006 and 2009.

Keep the combined and transport discs local pending rights clearance. The noncommercial terms exclude redistribution of copies and specifically address derived GIS databases. A separately built N03 disc can be considered for redistribution with attribution and the legacy terms. Article 3(2) permits non-database spatial results with source and processor credits. A screenshot that reproduces source linework should be reviewed for that particular use before publication. Keep the real-data screenshots local alongside the discs.

The release manifest pins 1,312 prefectural boundary archives and the two national transport archives by SHA-256. Install pyproj 3.7.2 in a Python environment and put its python3 on PATH. Run these commands from the repository root.

```sh
python3 scripts/atlas/mlit/fetch.py /path/to/archives combined
bun scripts/atlas/build-japan-history.ts /path/to/archives combined atlas-japan-history.iso
```

Use `boundaries` or `transport` in place of `combined` to build each independently. The builder reads GML latitude/longitude in JGD2000 (N03) or JGD2011 (later N03 and N05/N06), transforms to WGS84 with PROJ, then writes Atlas longitude/latitude in integer microdegrees. Rail and expressway version end years are inclusive. The build omits rail versions with an unknown (999) date instead of assigning an opening or closing year. This affects 10 section versions and 919 station versions in N05-22. Continuing records stop at the pinned release year. Boundaries show the latest snapshot until the next survey. A missing prefecture in a survey stays blank for that interval. The final snapshot ends before 2024. Run the synthetic reader tests with `python3 scripts/atlas/mlit/test_read.py`.

To use a disc locally, import the ISO into Filer and double-click it. The mounted volume is **Atlas Japan**. Open Atlas, choose World in Layers, expand Japan history and check the layers to draw. Eject the volume before mounting another variant.
