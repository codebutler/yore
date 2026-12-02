"""Synthetic fixtures for MLIT validity periods and repeated municipal boundaries."""
import unittest
from unittest.mock import patch
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import xml.etree.ElementTree as ET

from read import G, K, HREF, transport, boundaries


class HistoricalFeatures(unittest.TestCase):
    def test_station_uses_version_period_inclusive_last_year_and_unknown(self):
        root = ET.Element("Dataset")
        for start, end in [(1964, 1965), (999, 2010), (1964, 999), (2010, 9999)]:
            obj = ET.SubElement(root, K + "Station2")
            ET.SubElement(obj, G + "beginPosition").text = str(start)
            ET.SubElement(obj, G + "endPosition").text = str(end)
            ET.SubElement(obj, K + "loc", {HREF: "#point"})
        with patch("read.dataset", return_value=(root, None)), patch(
            "read.geometries", return_value=[("point", ((123, 456),))]
        ):
            self.assertEqual([(r["from"], r["until"]) for r in transport(None)],
                             [(1964, 1966), (2010, 2023)])

    def test_annual_gml_namespace_member_paths_and_crs_axis_order(self):
        for year, ns, datum in [(2021, G[1:-1], "JGD2000"),
                                (2022, "http://schemas.opengis.net/gml/3.2.1/gml.xsd", "JGD2011")]:
            with self.subTest(year=year), TemporaryDirectory() as directory:
                path = Path(directory) / f"N03-{year}0101_01_GML.zip"
                with ZipFile(path, "w") as archive:
                    prefix = "N03-example" + chr(92)
                    archive.writestr(prefix + "KS-META-example.xml", "<metadata/>")
                    archive.writestr(prefix + "N03-example.xml", f'''<dataset xmlns:g="{ns}" g:id="d">
                        <g:EnvelopeWithTimePeriod srsName="{datum} / (B, L)"/>
                        <g:Curve g:id="c"><g:posList>35 139 36 140</g:posList></g:Curve>
                        </dataset>''')
                item, = boundaries([path])
                self.assertEqual(item["line"], ((139000000, 35000000), (140000000, 36000000)))
                self.assertEqual((item["from"], item["until"]), (year, year + 1))

    def test_consecutive_snapshots_share_arcs_and_missing_surveys_leave_gaps(self):
        paths = [Path(f"N03-{date}1001_01_GML.zip") for date in (50, 55, 65)]
        with patch("read.dataset", return_value=(None, None)), patch(
            "read.geometries", return_value=[("curve", ((10, 20), (30, 40)))]
        ):
            self.assertEqual([(r["from"], r["until"]) for r in boundaries(paths)],
                             [(1950, 1960), (1965, 1970)])


if __name__ == "__main__":
    unittest.main()
