"""An item store in memory."""

from uuid import uuid4

from ..domain.item import Item


class MemoryItemStore:
    """Keeps items in memory. Replace it with a database adapter when the module needs one."""

    def __init__(self) -> None:
        self._items: dict[str, Item] = {}

    def next_id(self) -> str:
        return str(uuid4())

    def save(self, item: Item) -> None:
        self._items[item.item_id] = item
