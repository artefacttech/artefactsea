"""Wiring of the deployable: reads the config once and picks the adapters."""

from dataclasses import dataclass

from ...modules import {{FEATURE}} as feature
from ...shared.adapters.clock.system_clock import SystemClock
from ...shared.config.config import Config, load_config
from ...shared.logging.logger import Logger


@dataclass(frozen=True, slots=True)
class App:
    """The wired deployable: its config, its logger and its use cases."""

    config: Config
    logger: Logger
    store: feature.ItemStore
    clock: feature.Clock

    def register_item(self, data: feature.RegisterItemInput) -> feature.Item:
        return feature.register_item(self.store, self.clock, data)


def compose() -> App:
    """Read the config once and pick the adapters."""
    config = load_config()
    return App(
        config=config,
        logger=Logger(config),
        store=feature.MemoryItemStore(),
        clock=SystemClock(),
    )
