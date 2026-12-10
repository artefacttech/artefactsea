"""The item name rule of contracts/test-vectors/example.json. Every implementation runs it."""

import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest

from {{IMPORT_ROOT}}.modules.{{FEATURE}} import (
    Item,
    RegisterItemInput,
    ValidationError,
    register_item,
)

VECTOR = Path(__file__).parents[3] / "contracts" / "test-vectors" / "example.json"
CASES: list[dict[str, Any]] = json.loads(VECTOR.read_text(encoding="utf-8"))["cases"]


class NullStore:
    """A fake of the ItemStore port that keeps nothing."""

    def next_id(self) -> str:
        return "item-1"

    def save(self, item: Item) -> None:
        pass


class FixedClock:
    """A fake of the Clock port that always tells the same time."""

    def now(self) -> datetime:
        return datetime(2026, 1, 15, 9, 30, tzinfo=UTC)


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_item_name_rule(case: dict[str, Any]) -> None:
    data = RegisterItemInput(name=case["input"]["name"])

    if case["expected"].get("error") == "validation":
        with pytest.raises(ValidationError):
            register_item(NullStore(), FixedClock(), data)
    else:
        item = register_item(NullStore(), FixedClock(), data)
        assert item.name == case["expected"]["name"]
