import csv
from pathlib import Path


def test_juniper_csv_preserves_quoted_label_and_empty_last_field():
    fixture = Path(__file__).parent / "fixtures" / "juniper.csv"
    with fixture.open(encoding="utf-8", newline="") as source:
        rows = list(csv.reader(source, strict=True))

    assert rows == [
        ["fruit", "notes"],
        ["Apple, Granny Smith", "ripe"],
        ["Apple, Granny Smith", ""],
    ]
