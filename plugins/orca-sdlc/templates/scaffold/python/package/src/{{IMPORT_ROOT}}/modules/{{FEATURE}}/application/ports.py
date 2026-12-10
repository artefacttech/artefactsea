"""The ports of the module: what its use cases need from outside."""

from datetime import datetime
from typing import Protocol

from ..domain.item import Item


class ItemStore(Protocol):
    """Stores items. One store per aggregate, with its queries inside it."""

    def next_id(self) -> str: ...

    def save(self, item: Item) -> None: ...


class Clock(Protocol):
    """Tells the time. Use cases read it and pass the time to the domain."""

    def now(self) -> datetime: ...
