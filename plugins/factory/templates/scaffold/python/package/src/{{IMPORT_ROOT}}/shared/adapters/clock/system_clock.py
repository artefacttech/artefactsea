"""The clock of the host. Only entrypoints import adapters from shared/adapters/."""

from datetime import UTC, datetime


class SystemClock:
    """Tells the time of the host, in UTC."""

    def now(self) -> datetime:
        return datetime.now(UTC)
