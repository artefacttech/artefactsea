"""Use case: register an item."""

from dataclasses import dataclass

from ..domain.item import Item, create_item
from .ports import Clock, ItemStore


@dataclass(frozen=True, slots=True)
class RegisterItemInput:
    """The plain input of the use case."""

    name: str


def register_item(store: ItemStore, clock: Clock, data: RegisterItemInput) -> Item:
    """Register an item: check the name, stamp the time and save it."""
    item = create_item(item_id=store.next_id(), name=data.name, created_at=clock.now())
    store.save(item)
    return item
