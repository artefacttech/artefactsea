"""JSON log lines on stdout with the standard fields of the code standard."""

import json
import sys
import traceback
from collections.abc import Mapping
from datetime import UTC, datetime

from ..config.config import Config, LogLevel

_RANK: dict[str, int] = {"debug": 0, "info": 1, "warn": 2, "error": 3}


class Logger:
    """Writes one JSON object per line.

    The OpenTelemetry SDK adds trace_id, span_id and trace_flags once an entrypoint installs it.
    """

    def __init__(self, config: Config) -> None:
        self._config = config

    def log(
        self,
        level: LogLevel,
        event: str,
        msg: str,
        fields: Mapping[str, object] | None = None,
    ) -> None:
        if _RANK[level] < _RANK[self._config.log_level]:
            return
        line = {
            "ts": datetime.now(UTC).isoformat(),
            "level": level,
            "msg": msg,
            "event": event,
            "service": self._config.service,
            "env": self._config.env,
            "version": self._config.version,
            **(fields or {}),
        }
        sys.stdout.write(json.dumps(line) + "\n")


def exception_fields(error: BaseException) -> dict[str, str]:
    """The exception fields of the OpenTelemetry semantic conventions."""
    return {
        "exception.type": type(error).__name__,
        "exception.message": str(error),
        "exception.stacktrace": "".join(traceback.format_exception(error)),
    }
