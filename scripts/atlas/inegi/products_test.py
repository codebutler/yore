"""Regression checks for the zero-based API and historical cut-off."""

import unittest
from unittest.mock import patch
from io import BytesIO
import json

from products import list_products, select


def sheet(upc, edition, key="F13D65"):
    return dict(
        key=upc,
        edicion=edition,
        clave_carta=key,
        serie="II",
        escala="1:50 000",
        titulo="Conjunto de datos vectoriales de información topográfica",
        formatos=[{"extension": "SHP"}],
    )


class Products(unittest.TestCase):
    def test_select_latest_eligible_vector(self):
        old, later = sheet("1", 1995), sheet("2", 2000)
        scan = dict(sheet("3", 2002), formatos=[{"extension": "PDF"}])
        rows = [sheet("8", 2005), later, old, scan, sheet("4", 1994, "F13D66")]
        self.assertEqual(select(rows, 1995, ["F13D65"]), [old])
        self.assertEqual(select(rows, 2004, ["F13D65"]), [later])
        self.assertEqual(len(select(rows, 2004, [])), 2)

    def test_pagination_includes_the_first_page(self):
        pages = []

        def serve(req, **kwargs):
            page = json.loads(req.data)["pag"]
            pages.append(page)
            rows = (
                [dict(key=str(i)) for i in range(100)]
                if page == 0
                else [dict(key="100")]
            )
            return BytesIO(
                json.dumps(dict(success=True, list=dict(mapas=rows))).encode()
            )

        with patch("products.urlopen", serve):
            self.assertEqual(len(list_products("vector", 1995)), 101)
        self.assertEqual(pages, [0, 1])


if __name__ == "__main__":
    unittest.main()
