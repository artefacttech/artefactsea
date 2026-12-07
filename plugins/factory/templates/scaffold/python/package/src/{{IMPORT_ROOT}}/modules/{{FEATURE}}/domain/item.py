"""The item: the example record of the scaffold."""

from dataclasses import dataclass
from datetime import datetime

from .validation_error import ValidationError

MAX_NAME_LENGTH = 100


@dataclass(frozen=True, slots=True)
class Item:
    """A registered item. Domain values are immutable."""

    item_id: str
    name: str
    created_at: datetime


def create_item(item_id: str, name: str, created_at: datetime) -> Item:
    """Build an item from plain values. The caller passes the time: domain code reads no clock."""
    clean = name.strip()
    if not clean:
        raise ValidationError("The name is empty.")
    if len(clean) > MAX_NAME_LENGTH:
        raise ValidationError("The name is longer than 100 characters.")
    return Item(item_id=item_id, name=clean, created_at=created_at)
