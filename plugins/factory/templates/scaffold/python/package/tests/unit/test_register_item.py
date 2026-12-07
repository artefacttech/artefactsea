"""Unit tests of the register item use case, on fakes of the ports."""

from datetime import UTC, datetime

import pytest

from {{IMPORT_ROOT}}.modules.{{FEATURE}} import (
    Item,
    RegisterItemInput,
    ValidationError,
    register_item,
)

NOW = datetime(2026, 1, 15, 9, 30, tzinfo=UTC)


class FakeItemStore:
    """A fake of the ItemStore port: numbered ids, saved items kept in a list."""

    def __init__(self) -> None:
        self.saved: list[Item] = []
        self._count = 0

    def next_id(self) -> str:
        self._count += 1
        return f"item-{self._count}"

    def save(self, item: Item) -> None:
        self.saved.append(item)


class FixedClock:
    """A fake of the Clock port that always tells the same time."""

    def now(self) -> datetime:
        return NOW


def test_saves_the_item_with_a_new_id_and_the_current_time() -> None:
    store = FakeItemStore()

    item = register_item(store, FixedClock(), RegisterItemInput(name="Blue chair"))

    assert item == Item(item_id="item-1", name="Blue chair", created_at=NOW)
    assert store.saved == [item]


def test_rejects_an_empty_name_and_saves_nothing() -> None:
    store = FakeItemStore()

    with pytest.raises(ValidationError):
        register_item(store, FixedClock(), RegisterItemInput(name="  "))

    assert store.saved == []
