import csv
import unittest
from pathlib import Path


FIXTURE = Path(__file__).parent / "fixtures" / "juniper.csv"


class JuniperCsvTest(unittest.TestCase):
    def setUp(self):
        with FIXTURE.open(encoding="utf-8", newline="") as stream:
            self.rows = list(csv.reader(stream, strict=True))

    def test_quoted_fruit_label(self):
        self.assertEqual(self.rows[1], ["1", "Pear, Conference", "ripe"])

    def test_trailing_comma(self):
        self.assertEqual(self.rows[2], ["2", "Plum", ""])


if __name__ == "__main__":
    unittest.main()
